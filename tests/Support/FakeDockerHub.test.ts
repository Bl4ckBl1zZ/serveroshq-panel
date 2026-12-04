import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { FakeDockerHub } from './FakeDockerHub';

const HUB = 'https://hub.docker.com/v2';
const OLD = 'sha256:' + '1'.repeat(64);
const EDGE = 'sha256:' + '2'.repeat(64);
const NEW = 'sha256:' + '3'.repeat(64);

afterEach(() => resetHttpFakes());

function install(): FakeDockerHub {
    return FakeDockerHub.install()
        .user('liam', FakeDockerHub.TOKEN, ['acme'])
        .repository('liam/notes', { latest: OLD }, false)
        .repository('acme/web', { latest: OLD, edge: EDGE }, true, {}, 3000)
        .repository('other/secret', { latest: OLD });
}

async function login(): Promise<string> {
    const response = await Http.post(`${HUB}/auth/token`, { identifier: 'liam', secret: FakeDockerHub.TOKEN });

    return response.json('access_token');
}

describe('FakeDockerHub', () => {
    test('issues an access token and refuses a wrong secret', async () => {
        const hub = install();

        expect(await login()).toBe('fake-hub-access-liam-1');
        const wrong = await Http.post(`${HUB}/auth/token`, { identifier: 'liam', secret: FakeDockerHub.OTHER_TOKEN });
        expect(wrong.status()).toBe(401);
        expect(wrong.body()).toBe('{"message":"Incorrect authentication credentials","errinfo":null}');
        expect(hub.calls[0]).toEqual({ method: 'POST', host: 'hub.docker.com', path: 'auth/token', query: {}, body: { identifier: 'liam', secret: FakeDockerHub.TOKEN }, auth: null });
    });

    test('lists the repositories of a namespace the user sees, paged', async () => {
        const hub = install();
        const token = await login();

        const page = await Http.withToken(token).get(`${HUB}/namespaces/acme/repositories`, { page_size: 100 });
        expect(page.body()).toBe(
            '{"count":1,"next":null,"previous":null,"results":[{"name":"web","namespace":"acme","repository_type":"image","is_private":true,"description":"","pull_count":12,"last_updated":"2026-11-21T10:00:00.000000Z"}]}',
        );
        expect((await Http.withToken(token).get(`${HUB}/namespaces/other/repositories`)).status()).toBe(404);
        expect((await Http.get(`${HUB}/namespaces/acme/repositories`)).json()).toEqual({ message: 'unauthorized', errinfo: null });
        expect(hub.called('hub.docker.com')).toEqual(['POST auth/token', 'GET namespaces/acme/repositories', 'GET namespaces/other/repositories', 'GET namespaces/acme/repositories']);
        expect(hub.calls[1].query).toEqual({ page_size: '100' });
    });

    test('lists tags with the exposed port and gets one tag', async () => {
        install();
        const token = await login();

        const tags = await Http.withToken(token).get(`${HUB}/namespaces/acme/repositories/web/tags`);
        expect(tags.json('count')).toBe(2);
        expect(tags.json('results.1')).toMatchObject({ id: 2, name: 'edge', full_size: 52_000_002, digest: EDGE, last_updated: '2026-11-22T09:00:00.000000Z' });
        expect(tags.json('results.0.images.0.layers')).toEqual([{ digest: null, size: 0, instruction: 'EXPOSE 3000/tcp' }]);

        expect((await Http.withToken(token).get(`${HUB}/namespaces/acme/repositories/web/tags/edge`)).json('digest')).toBe(EDGE);
        expect((await Http.withToken(token).get(`${HUB}/namespaces/acme/repositories/web/tags/nope`)).status()).toBe(404);
        expect((await Http.withToken(token).get(`${HUB}/namespaces/liam/repositories/notes/tags/latest`)).json('images.0.layers')).toEqual([]);
    });

    test('the registry hands out pull tokens and answers manifests with the digest', async () => {
        const hub = install();

        const anonymous = await Http.get('https://auth.docker.io/token', { service: 'registry.docker.io', scope: 'repository:liam/notes:pull' });
        expect(anonymous.json('token')).toBe('pull-token-anonymous');
        expect((await Http.withBasicAuth('liam', 'nope').get('https://auth.docker.io/token')).json()).toEqual({ details: 'incorrect username or password' });
        const token = (await Http.withBasicAuth('liam', FakeDockerHub.TOKEN).get('https://auth.docker.io/token')).json('token');
        expect(token).toBe('pull-token-liam');

        const unauth = await Http.head('https://registry-1.docker.io/v2/acme/web/manifests/latest');
        expect(unauth.status()).toBe(401);
        expect(unauth.header('WWW-Authenticate')).toBe('Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:acme/web:pull"');

        const denied = await Http.withToken('pull-token-anonymous').head('https://registry-1.docker.io/v2/acme/web/manifests/latest');
        expect(denied.header('WWW-Authenticate')).toBe('Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:acme/web:pull",error="insufficient_scope"');

        hub.push('acme/web', 'latest', NEW);
        const ok = await Http.withToken(token).head('https://registry-1.docker.io/v2/acme/web/manifests/latest');
        expect(ok.status()).toBe(200);
        expect(ok.header('Docker-Content-Digest')).toBe(NEW);
        expect((await Http.withToken(token).head('https://registry-1.docker.io/v2/acme/web/manifests/v9')).status()).toBe(404);
        expect((await Http.withToken('pull-token-anonymous').head('https://registry-1.docker.io/v2/liam/notes/manifests/latest')).header('Docker-Content-Digest')).toBe(OLD);

        expect(hub.called('registry-1.docker.io')).toHaveLength(5);
        expect(hub.called('auth.docker.io')).toEqual(['GET token', 'GET token', 'GET token']);
        expect(hub.calls[0].query).toEqual({ service: 'registry.docker.io', scope: 'repository:liam/notes:pull' });
    });

    test('failNext fails the next call to a path once, with its body', async () => {
        const hub = install();
        const token = await login();
        hub.failNext('namespaces/acme/repositories', 503).failNext('namespaces/acme/repositories', 429, { message: 'slow down' });

        const first = await Http.withToken(token).get(`${HUB}/namespaces/acme/repositories`);
        expect(first.status()).toBe(503);
        expect(first.body()).toBe('[]');
        expect((await Http.withToken(token).get(`${HUB}/namespaces/acme/repositories`)).json()).toEqual({ message: 'slow down' });
        expect((await Http.withToken(token).get(`${HUB}/namespaces/acme/repositories`)).status()).toBe(200);
    });
});
