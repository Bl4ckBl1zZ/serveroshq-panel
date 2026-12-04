import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { config, resetConfig } from '@/server/laravel/config';
import { FakeSlack } from './FakeSlack';

const API = 'https://slack.com/api';

const bot = () => Http.withToken(FakeSlack.TOKEN);

const message = {
    text: 'Deploy web-1?',
    blocks: [
        { type: 'section', text: { type: 'mrkdwn', text: '*Deploy* web-1' } },
        {
            type: 'actions',
            elements: [
                { type: 'button', action_id: 'approve', text: { type: 'plain_text', text: 'Approve' }, value: 'a1' },
                { type: 'button', action_id: 'decline', text: { type: 'plain_text', text: 'Decline' }, value: 'd1' },
                'not-an-element',
            ],
        },
    ],
};

afterEach(() => {
    resetHttpFakes();
    resetConfig();
});

describe('FakeSlack', () => {
    test('install sets the Slack app config', () => {
        FakeSlack.install();

        expect(config('services.slack_app')).toEqual({ client_id: 'fake-client-id', client_secret: 'fake-client-secret', signing_secret: FakeSlack.SECRET });
    });

    test('exchanges the OAuth code with the app credentials', async () => {
        const fake = FakeSlack.install();

        expect((await Http.asForm().post(`${API}/oauth.v2.access`, { code: FakeSlack.CODE })).json()).toEqual({ ok: false, error: 'invalid_client_id' });
        const client = () => Http.asForm().withBasicAuth('fake-client-id', 'fake-client-secret');
        expect((await client().post(`${API}/oauth.v2.access`, { code: 'nope' })).json('error')).toBe('invalid_code');

        const ok = await client().post(`${API}/oauth.v2.access`, { code: FakeSlack.CODE, redirect_uri: 'https://panel.test/cb' });
        expect(ok.json('access_token')).toBe(FakeSlack.TOKEN);
        expect(ok.json('team')).toEqual({ name: 'Acme Slack', id: FakeSlack.TEAM });
        expect(fake.calls[2]).toEqual({ method: 'oauth.v2.access', args: { code: FakeSlack.CODE, redirect_uri: 'https://panel.test/cb' } });
    });

    test('answers auth.test, conversations.list and users.info', async () => {
        const fake = FakeSlack.install();
        fake.users.U0SAM0001 = { id: 'U0SAM0001', name: 'sam' };

        expect((await bot().asForm().post(`${API}/auth.test`)).json('team_id')).toBe(FakeSlack.TEAM);
        const list = await bot().get(`${API}/conversations.list`, { types: 'public_channel,private_channel', limit: 200 });
        expect(list.body()).toBe(
            '{"ok":true,"channels":[{"id":"C0ALERTS1","name":"ops","is_private":false,"is_member":true},{"id":"C0DEPLOY1","name":"deploys","is_private":false,"is_member":true},{"id":"C0RANDOM1","name":"random","is_private":false,"is_member":false},{"id":"G0PRIVATE","name":"oncall","is_private":true,"is_member":true}],"response_metadata":{"next_cursor":""}}',
        );
        expect((await bot().get(`${API}/users.info`, { user: 'U0SAM0001' })).json('user')).toEqual({ id: 'U0SAM0001', name: 'sam' });
        expect((await bot().get(`${API}/users.info`, { user: 'U0NOBODY' })).json()).toEqual({ ok: false, error: 'user_not_found' });
        expect((await bot().post(`${API}/team.info`)).json()).toEqual({ ok: false, error: 'unknown_method' });

        expect(fake.methods()).toEqual(['auth.test', 'conversations.list', 'users.info', 'users.info', 'team.info']);
        expect(fake.calls[1].args).toEqual({ types: 'public_channel,private_channel', limit: '200' });
    });

    test('posts and updates messages by channel and ts', async () => {
        const fake = FakeSlack.install();

        const posted = await bot().post(`${API}/chat.postMessage`, { channel: 'C0ALERTS1', ...message });
        expect(posted.json()).toEqual({ ok: true, channel: 'C0ALERTS1', ts: '1764200000.000100', message: { text: 'Deploy web-1?' } });
        expect((await bot().post(`${API}/chat.postMessage`, { channel: 'C0RANDOM1', text: 'x' })).json('error')).toBe('not_in_channel');
        expect((await bot().post(`${API}/chat.postMessage`, { channel: 'C0NOPE', text: 'x' })).json('error')).toBe('channel_not_found');

        expect((await bot().post(`${API}/chat.update`, { channel: 'C0ALERTS1', ts: '1764200000.000100', text: 'Deployed' })).json()).toEqual({ ok: true, channel: 'C0ALERTS1', ts: '1764200000.000100' });
        expect((await bot().post(`${API}/chat.update`, { channel: 'C0ALERTS1', ts: '1.000100', text: 'x' })).json('error')).toBe('message_not_found');

        expect(fake.messages.C0ALERTS1['1764200000.000100']).toMatchObject({ channel: 'C0ALERTS1', text: 'Deployed', ts: '1764200000.000100' });
        expect(fake.posted()).toHaveLength(3);
        expect(fake.posted('chat.update')[0]).toEqual({ channel: 'C0ALERTS1', ts: '1764200000.000100', text: 'Deployed' });
    });

    test('reads buttons and text out of a message', () => {
        expect(FakeSlack.actionIds(message)).toEqual(['approve', 'decline']);
        expect(FakeSlack.button(message, 'decline')).toMatchObject({ value: 'd1' });
        expect(FakeSlack.button(message, 'nope')).toBeNull();
        expect(FakeSlack.text(message)).toBe('Deploy web-1?\n*Deploy* web-1\nApprove\nDecline');
    });

    test('a wrong token is invalid_auth, failNext fails a method once, response_urls are recorded', async () => {
        const fake = FakeSlack.install();
        expect((await Http.withToken('nope').post(`${API}/auth.test`)).json()).toEqual({ ok: false, error: 'invalid_auth' });

        fake.failNext('chat.postMessage', 'ratelimited');
        const failed = await bot().post(`${API}/chat.postMessage`, { channel: 'C0ALERTS1', text: 'x' });
        expect(failed.status()).toBe(200);
        expect(failed.json()).toEqual({ ok: false, error: 'ratelimited' });
        expect((await bot().post(`${API}/chat.postMessage`, { channel: 'C0ALERTS1', text: 'x' })).json('ok')).toBe(true);

        const hook = await Http.post('https://hooks.slack.com/commands/T0FAKE001/1/fake', { text: 'Done', replace_original: true });
        expect(hook.body()).toBe('ok');
        expect(fake.responses).toEqual([{ url: 'https://hooks.slack.com/commands/T0FAKE001/1/fake', body: { text: 'Done', replace_original: true } }]);
    });
});
