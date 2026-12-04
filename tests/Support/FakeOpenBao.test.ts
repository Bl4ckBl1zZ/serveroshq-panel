import { afterEach, describe, expect, test } from 'vitest';
import { ConnectionException, Http, resetHttpFakes } from '@/server/httpClient';
import { FakeOpenBao } from './FakeOpenBao';

const BAO = 'https://bao.example.com:8200/v1/';
const vault = (token: string = FakeOpenBao.TOKEN) => Http.withHeaders({ 'X-Vault-Token': token });

afterEach(() => resetHttpFakes());

describe('FakeOpenBao', () => {
    test('health is 200, 503 sealed and 473 on a performance standby unless perfstandbyok', async () => {
        const bao = FakeOpenBao.install();
        const healthy = await Http.get(BAO + 'sys/health');
        expect(healthy.status()).toBe(200);
        expect(healthy.json()).toEqual({ initialized: true, sealed: false, standby: false, performance_standby: false, version: '2.4.1', cluster_name: 'bao-prod' });

        bao.sealed = true;
        expect((await Http.get(BAO + 'sys/health')).status()).toBe(503);
        expect((await Http.get(BAO + 'sys/health?sealedcode=200')).status()).toBe(200);

        bao.sealed = false;
        bao.performanceStandby = true;
        expect((await Http.get(BAO + 'sys/health')).status()).toBe(473);
        expect((await Http.get(BAO + 'sys/health', { perfstandbyok: 'true' })).status()).toBe(200);
        expect(bao.calls[0].host).toBe('bao.example.com');
    });

    test('looks up its token and lists a mount on the second host', async () => {
        const bao = FakeOpenBao.install();
        const lookup = await vault().get('https://10.0.0.7:8200/v1/auth/token/lookup-self');
        expect(lookup.json()).toEqual({ data: { policies: ['default', 'serveros-read'], expire_time: '2027-01-15T10:00:00Z' } });

        const mount = await vault().get(BAO + 'sys/internal/ui/mounts/secret/data/app');
        expect(mount.json()).toEqual({ data: { type: 'kv', options: { version: '2' }, path: 'secret/' } });

        const denied = await vault().get(BAO + 'sys/internal/ui/mounts/other');
        expect(denied.status()).toBe(403);
        expect(denied.json('errors.0')).toBe('preflight capability check returned 403, please ensure client’s policies grant access to path "other/"');
        expect(bao.called()).toEqual(['GET auth/token/lookup-self', 'GET sys/internal/ui/mounts/secret/data/app', 'GET sys/internal/ui/mounts/other']);
    });

    test('refuses an unknown token', async () => {
        FakeOpenBao.install();
        const response = await vault('s.nope').get(BAO + 'auth/token/lookup-self');
        expect(response.status()).toBe(403);
        expect(response.body()).toBe('{"errors":["permission denied"]}');
    });

    test('logs in with AppRole and counts secret ID uses', async () => {
        const bao = FakeOpenBao.install();
        bao.secretIdUses = 1;
        const ok = await Http.post(BAO + 'auth/approle/login', { role_id: FakeOpenBao.ROLE_ID, secret_id: FakeOpenBao.SECRET_ID });
        expect(ok.json('auth.client_token')).toBe(FakeOpenBao.LOGIN_TOKEN);
        expect(bao.secretIdUses).toBe(0);

        const spent = await Http.post(BAO + 'auth/approle/login', { role_id: FakeOpenBao.ROLE_ID, secret_id: FakeOpenBao.SECRET_ID });
        expect(spent.status()).toBe(400);
        expect(spent.json()).toEqual({ errors: ['invalid role or secret ID'] });

        bao.loginRefused = 'source address "1.2.3.4" unauthorized through CIDR restrictions on the secret ID';
        expect((await Http.post(BAO + 'auth/approle/login', {})).json('errors.0')).toContain('CIDR');
        expect(bao.calls[0].body).toEqual({ role_id: FakeOpenBao.ROLE_ID, secret_id: FakeOpenBao.SECRET_ID });
    });

    test('a namespace it does not have is 404', async () => {
        const bao = FakeOpenBao.install();
        const missing = await vault().withHeaders({ 'X-Vault-Namespace': 'team-b/' }).get(BAO + 'auth/token/lookup-self');
        expect(missing.status()).toBe(404);
        expect(missing.json()).toEqual({ errors: ['namespace not found'] });
        expect((await vault().withHeaders({ 'X-Vault-Namespace': '/team-a/' }).get(BAO + 'auth/token/lookup-self')).status()).toBe(200);
        expect(bao.calls[0].namespace).toBe('team-b/');
    });

    test('an untrusted certificate fails the connection like curl', async () => {
        const bao = FakeOpenBao.install();
        bao.untrusted = true;
        await expect(Http.get(BAO + 'sys/health')).rejects.toThrow(ConnectionException);
        await expect(Http.get(BAO + 'sys/health')).rejects.toThrow(
            'cURL error 60: SSL certificate problem: self-signed certificate (see https://curl.haxx.se/libcurl/c/libcurl-errors.html)',
        );
        expect(bao.called()).toEqual(['GET sys/health', 'GET sys/health']);
    });

    test('revokes its token', async () => {
        FakeOpenBao.install();
        expect((await vault(FakeOpenBao.LOGIN_TOKEN).post(BAO + 'auth/token/revoke-self')).status()).toBe(204);
    });
});
