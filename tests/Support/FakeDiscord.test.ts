import { createPublicKey, verify } from 'node:crypto';
import { afterEach, describe, expect, test } from 'vitest';
import { Http, resetHttpFakes } from '@/server/httpClient';
import { config, resetConfig } from '@/server/laravel/config';
import { FakeDiscord } from './FakeDiscord';

const API = 'https://discord.com/api/v10/';
const bot = () => Http.withHeaders({ Authorization: 'Bot ' + FakeDiscord.BOT_TOKEN });

afterEach(() => {
    resetHttpFakes();
    resetConfig();
});

describe('FakeDiscord', () => {
    test('install configures the app and makes a key pair that signs requests', () => {
        const discord = FakeDiscord.install();
        expect(config('services.discord.application_id')).toBe(FakeDiscord.APP);
        expect(config('services.discord.public_key')).toBe(discord.publicKey);
        expect(discord.publicKey).toMatch(/^[0-9a-f]{64}$/);

        const headers = discord.sign('{"type":1}', '1700000000');
        expect(headers['X-Signature-Timestamp']).toBe('1700000000');
        const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: Buffer.from(discord.publicKey, 'hex').toString('base64url') }, format: 'jwk' });
        expect(verify(null, Buffer.from('1700000000{"type":1}'), key, Buffer.from(headers['X-Signature-Ed25519'], 'hex'))).toBe(true);
    });

    test('lists the guild channels with the bot token', async () => {
        FakeDiscord.install();
        const response = await bot().get(API + 'guilds/' + FakeDiscord.GUILD + '/channels');
        expect(response.status()).toBe(200);
        expect(response.json().map((c: { name: string }) => c.name)).toEqual(['Text channels', 'deploys', 'alerts', 'Voice']);
    });

    test('refuses a call without the bot token', async () => {
        const discord = FakeDiscord.install();
        const response = await Http.get(API + 'guilds/' + FakeDiscord.GUILD);
        expect(response.status()).toBe(401);
        expect(response.body()).toBe('{"message":"401: Unauthorized","code":0}');
        expect(discord.calls).toHaveLength(1);
    });

    test('posts and edits messages, with ids past 2^53', async () => {
        const discord = FakeDiscord.install();
        const posted = await bot().post(API + 'channels/' + FakeDiscord.ALERTS + '/messages', { content: 'Down' });
        expect(posted.json()).toEqual({ id: '1400000000000000001', channel_id: FakeDiscord.ALERTS, content: 'Down' });

        const edited = await bot().patch(API + 'channels/' + FakeDiscord.ALERTS + '/messages/1400000000000000001', { content: 'Up' });
        expect(edited.json('content')).toBe('Up');
        expect(discord.messages['1400000000000000001']).toEqual({ channel: FakeDiscord.ALERTS, body: { content: 'Up' } });

        const missing = await bot().patch(API + 'channels/' + FakeDiscord.ALERTS + '/messages/1', { content: 'x' });
        expect(missing.status()).toBe(404);
        expect(missing.json('code')).toBe(10008);
        expect(discord.called('POST', '#^channels/\\d+/messages$#')).toHaveLength(1);
        expect(discord.called('PATCH', /messages/)).toHaveLength(2);
    });

    test('registers commands with ids', async () => {
        const discord = FakeDiscord.install();
        const response = await bot().put(API + 'applications/' + FakeDiscord.APP + '/guilds/' + FakeDiscord.GUILD + '/commands', [{ name: 'ack' }, { name: 'status' }]);
        expect(response.json()).toEqual([
            { name: 'ack', id: '1500000000000000000', application_id: FakeDiscord.APP, guild_id: FakeDiscord.GUILD },
            { name: 'status', id: '1500000000000000001', application_id: FakeDiscord.APP, guild_id: FakeDiscord.GUILD },
        ]);
        expect(discord.commands[FakeDiscord.GUILD]).toEqual([{ name: 'ack' }, { name: 'status' }]);
    });

    test('fails the next call on demand, with an empty list body by default', async () => {
        const discord = FakeDiscord.install();
        discord.failNext('GET guilds/' + FakeDiscord.GUILD, 500);
        const failed = await bot().get(API + 'guilds/' + FakeDiscord.GUILD);
        expect(failed.status()).toBe(500);
        expect(failed.body()).toBe('[]');
        expect((await bot().get(API + 'guilds/' + FakeDiscord.GUILD)).json('name')).toBe('Acme ops');
    });

    test('answers Unknown Guild when the bot left', async () => {
        const discord = FakeDiscord.install();
        discord.inGuild = false;
        const response = await bot().get(API + 'guilds/' + FakeDiscord.GUILD);
        expect(response.status()).toBe(404);
        expect(response.json()).toEqual({ message: 'Unknown Guild', code: 10004 });
    });

    test('exchanges the OAuth code and revokes', async () => {
        const discord = FakeDiscord.install();
        const ok = await Http.asForm()
            .withBasicAuth(FakeDiscord.APP, FakeDiscord.SECRET)
            .post(API + 'oauth2/token', { grant_type: 'authorization_code', code: FakeDiscord.CODE });
        expect(ok.json('access_token')).toBe('fake-oauth-access-token');
        expect(ok.json('guild.id')).toBe(FakeDiscord.GUILD);

        const bad = await Http.asForm().withBasicAuth(FakeDiscord.APP, FakeDiscord.SECRET).post(API + 'oauth2/token', { grant_type: 'authorization_code', code: 'nope' });
        expect(bad.status()).toBe(400);
        expect(bad.json()).toEqual({ error: 'invalid_grant' });

        const revoked = await Http.asForm().post(API + 'oauth2/token/revoke', { token: 'x' });
        expect(revoked.body()).toBe('[]');
        expect(discord.called('POST', '#^oauth2/token/revoke$#')).toHaveLength(1);
    });
});
