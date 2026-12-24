/** tests/Feature/CredentialFormsTest.php */
import { generateKeyPairSync } from 'node:crypto';
import { beforeEach, expect, test } from 'vitest';
import { db } from '@/server/db';
import { Plan } from '@/server/enums/Plan';
import { Factory, Http } from '@/server/httpClient';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Log } from '@/server/log';
import { Integration } from '@/server/models/Integration';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceAiKey } from '@/server/models/WorkspaceAiKey';
import { SelfHostedEntitlements } from '@/server/support/Entitlements/SelfHostedEntitlements';
import { GrafanaPush } from '@/server/support/Integrations/Grafana/GrafanaPush';
import { HostResolver } from '@/server/support/Monitors/HostResolver';
import { WorkspaceFactory } from '@tests/factories';
import { actingAs, config, pestTest, type TestResponse } from '@tests/harness';

/**
 * A form that's turned down sends the browser back with its input and the
 * errors in the session. Neither may hold the credential that was typed.
 */
function expectSessionWithout(response: TestResponse, ...secrets: string[]): void {
    const session = JSON.stringify(response.session!.all());
    for (const secret of secrets) expect(session).not.toContain(secret);
}

const oldInput = (response: TestResponse): Record<string, unknown> => response.session!.getOldInput<Record<string, unknown>>();

const ownerOf = async (workspace: Workspace): Promise<User> => (await workspace.related<User>('owner'))!;

async function grafanaAccount(workspace: Workspace): Promise<Integration> {
    const credentials = { url: 'https://acme.grafana.net', token: 'fake-grafana-service-account-token' };

    return (await workspace.integrations().create({
        provider: 'grafana',
        label: 'Acme',
        credentials,
        fingerprint: Integration.fingerprintOf('grafana', credentials),
        status: Integration.CONNECTED,
    })) as Integration;
}

beforeEach(() => {
    app.instance(
        HostResolver.KEY,
        new (class extends HostResolver {
            protected override async addresses(): Promise<string[]> {
                return ['52.95.150.10'];
            }
        })(),
    );
});

test('a turned-down Grafana metrics form shows the panel’s words, not what the OTLP endpoint said', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const owner = await ownerOf(workspace);
    const grafana = await grafanaAccount(workspace);
    const token = 'glc_fake-otlp-token-for-tests-1111';
    const form = { endpoint: 'https://otlp.example.com/otlp', instance: '1234567', token };
    const url = `${workspace.url()}/integrations/${grafana.id}/grafana/push`;
    Http.fake({ 'otlp.example.com/*': Http.response({ message: `bad request for ${token}` }, 400) });

    expectSessionWithout((await actingAs(owner).put(url, form)).assertSessionHasErrors({ endpoint: 'Grafana turned the request down (HTTP 400).' }), token);

    Http.swap(new Factory());
    Http.fake({ 'otlp.example.com/*': Http.response({ partialSuccess: { rejectedDataPoints: 3, errorMessage: `not for ${token}` } }) });
    expectSessionWithout((await actingAs(owner).put(url, form)).assertSessionHasErrors({ endpoint: 'Grafana turned the request down (HTTP 200).' }), token);
});

test('a scheduled push keeps what the endpoint said, without the token as sent, URL-encoded or in the Basic auth value', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const grafana = await grafanaAccount(workspace);
    const token = 'glc_fake+otlp/token-for-tests=3333';
    Http.fake({ 'otlp.example.com/*': Http.response([]) });
    (await actingAs(await ownerOf(workspace)).put(`${workspace.url()}/integrations/${grafana.id}/grafana/push`, { endpoint: 'https://otlp.example.com/otlp', instance: '1234567', token })).assertSessionHasNoErrors();

    const basic = Buffer.from('1234567:' + token).toString('base64');
    Http.swap(new Factory());
    Http.fake({ 'otlp.example.com/*': Http.response(`denied ${token} ${encodeURIComponent(token)} Basic ${basic}`, 400) });
    await GrafanaPush.make().push((await grafana.fresh())!);

    const error = GrafanaPush.of((await grafana.fresh())!)!.error;
    expect(error).toBe('The OTLP endpoint answered 400: denied … … Basic ….');
    expect(error).not.toContain('token-for-tests');
});

test('a turned-down monitor alerts form keeps the Telegram token and the webhook link out of the session', async () => {
    const workspace = await WorkspaceFactory.new().create();
    const token = '123456789:fake-telegram-token-for-tests-0000000';
    const webhook = 'https://hooks.example.com/services/fake-webhook-key-for-tests';

    const response = await actingAs(await ownerOf(workspace)).put(`${workspace.url()}/monitor-alerts`, { email: 'not a yes or no', webhook, telegram_chat: '-1001234567', telegram_token: token });
    response.assertSessionHasErrors('email').assertSessionHasInput('telegram_chat', '-1001234567');

    expect(oldInput(response)).not.toHaveProperty('telegram_token');
    expect(oldInput(response)).not.toHaveProperty('webhook');
    expectSessionWithout(response, token, 'fake-webhook-key-for-tests');
});

pestTest(
    'connecting shows one of the panel’s fixed messages, never what the provider says back with the credential in it',
    {
        'Cloudflare, in a 200 that says it failed': [
            'cloudflare',
            'token',
            'api.cloudflare.com',
            { success: false, errors: [{ code: 7003, message: 'no token SECRET' }] },
            200,
            'Cloudflare couldn’t use these details. Check them and try again.',
        ],
        'R2, in a 200 that says it failed': [
            'r2',
            'token',
            'api.cloudflare.com',
            { success: false, errors: [{ code: 7003, message: 'no token SECRET' }] },
            200,
            'Cloudflare R2 couldn’t use these details. Check them and try again.',
        ],
        'Linear, in GraphQL errors': ['linear', 'api_key', 'api.linear.app', { errors: [{ message: 'key SECRET is not valid here' }] }, 200, 'Linear turned the request down (HTTP 200).'],
        'Linear, refusing a permission': [
            'linear',
            'api_key',
            'api.linear.app',
            { errors: [{ message: 'SECRET may not', extensions: { code: 'FORBIDDEN' } }] },
            200,
            'Linear says these details aren’t allowed to do that. Check their permissions.',
        ],
        'DigitalOcean, in a plain HTTP error': [
            'digitalocean',
            'token',
            'api.digitalocean.com',
            { id: 'bad_request', message: 'token SECRET (Basic BASIC) is malformed' },
            400,
            'DigitalOcean turned the request down (HTTP 400).',
        ],
    } as Record<string, [string, string, string, Record<string, unknown>, number, string]>,
    async (provider, field, host, answer, status, message) => {
        const workspace = await WorkspaceFactory.new().create();
        const secret = `fake-credential-for-tests-${provider}-4444`;
        const basic = Buffer.from('id:' + secret).toString('base64');
        Http.fake({ [host + '/*']: Http.response(JSON.parse(JSON.stringify(answer).replaceAll('SECRET', secret).replaceAll('BASIC', basic)) as Record<string, unknown>, status) });
        const spy = Log.spy();

        const response = await actingAs(await ownerOf(workspace)).post(`${workspace.url()}/integrations/connect/${provider}`, { credentials: { [field]: secret } });
        response.assertSessionHasErrors({ ['credentials.' + field]: message });

        expect(await Integration.query().count()).toBe(0);
        expectSessionWithout(response, secret);
        spy.shouldHaveReceived('info').withArgs(
            (said: string, context: Record<string, unknown>) => said === 'Connecting an integration failed' && Object.keys(context).sort().join() === 'provider,reason,status',
        );
        const logged = JSON.stringify(spy.calls);
        expect(logged).not.toContain(secret);
        expect(logged).not.toContain(basic);
    },
);

test('a turned-down AI key form keeps the key out of the session', async () => {
    Http.fake({ 'api.openai.com/*': Http.response({ error: { message: 'Incorrect API key' } }, 401) });
    const workspace = await WorkspaceFactory.new().onPlan(Plan.Pro).create();
    const key = 'sk-proj-fake-' + 'c'.repeat(40);

    const response = await actingAs(await ownerOf(workspace)).put(`${workspace.url()}/settings/ai/openai`, { key, model: 'gpt-test' });
    response.assertSessionHasErrors({ key: 'OpenAI didn’t accept that key.' }).assertSessionHasInput('model', 'gpt-test');

    expect(await WorkspaceAiKey.query().count()).toBe(0);
    expect(oldInput(response)).not.toHaveProperty('key');
    expectSessionWithout(response, key);
});

test('a turned-down GitHub App form keeps the client secret, private key and webhook secret out of the session', async () => {
    config({
        'services.github_app': { id: null, slug: null, client_id: null, client_secret: null, private_key: null, webhook_secret: null },
        'serveros.edition': 'self-hosted',
    });
    app.forgetInstance('entitlements');
    app.instance('entitlements', new SelfHostedEntitlements());
    await db().updateTable('install_identity').set({ set_up_at: now().toDateTimeString() } as never).where('id', '=', 1).execute();
    const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    Http.swap(new Factory());
    Http.fake({
        'api.github.com/app': Http.response({ id: 4242, slug: 'serveros-acme' }),
        'github.com/login/oauth/access_token': Http.response({ error: 'incorrect_client_credentials' }),
    });
    const workspace = await WorkspaceFactory.new().create();

    const response = await actingAs(await ownerOf(workspace)).put(`${workspace.url()}/settings/github/app`, {
        app_id: '4242',
        client_id: 'Iv23liabc',
        client_secret: 'fake-client-secret-for-tests',
        private_key: pem,
        webhook_secret: 'fake-webhook-secret-for-tests',
    });
    response.assertSessionHasErrors('client_secret').assertSessionHasInput('client_id', 'Iv23liabc');

    for (const field of ['client_secret', 'private_key', 'webhook_secret']) expect(oldInput(response)).not.toHaveProperty(field);
    expectSessionWithout(response, 'fake-client-secret-for-tests', 'fake-webhook-secret-for-tests', pem.split('\n')[1]);
});
