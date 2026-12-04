/**
 * The Security page's own props (SecurityController::props) checked against PHP:
 * devices from the sessions table (hashed keys, View as and unreadable payloads
 * hidden, newest first), connected accounts and the account history.
 * Fixture from port/oracle/probes/SettingsSecurityProbeTest.php.
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { db } from '@/server/db';
import { AccountEvent } from '@/server/models/AccountEvent';
import { UserFactory } from '@tests/factories';
import { actingAs, config, route, travelTo } from '@tests/harness';

const fixture = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../fixtures/settings/security_props.json'), 'utf8')) as Record<string, unknown>;

test('the Security page has the props PHP gives it', async () => {
    config({ 'app.key': 'base64:xemUQEJt2rk3fJUE9BbIKLYxaOwqNX9LZVc3oLWKWO0=', 'services.github.client_id': 'id', 'services.github.client_secret': 'secret', 'services.google.client_id': null });
    travelTo(new Date('2026-12-03T10:00:00Z'));
    const user = await UserFactory.new().create({ name: 'Ada', email: 'ada@example.com' });
    await user.socialAccounts().create({ provider: 'github', provider_id: '42', email: 'ada@github.test' });
    travelTo(new Date('2026-12-03T11:00:00Z'));
    await AccountEvent.record(user, 'password.changed');
    const chrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
    const firefox = 'Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0';
    const b64 = (s: string) => Buffer.from(s).toString('base64');
    await db()
        .insertInto('sessions')
        .values([
            { id: 'sess-a', user_id: user.id, ip_address: '10.0.0.1', user_agent: chrome, payload: b64('{"_token":"x"}'), last_activity: 1796295600 },
            { id: 'sess-b', user_id: user.id, ip_address: '10.0.0.2', user_agent: firefox, payload: b64('{"_token":"y"}'), last_activity: 1796299200 },
            { id: 'sess-c', user_id: user.id, ip_address: '10.0.0.3', user_agent: firefox, payload: b64('{"impersonator_id":1}'), last_activity: 1796299300 },
            { id: 'sess-d', user_id: user.id, ip_address: '10.0.0.4', user_agent: null, payload: 'not json', last_activity: 1796299400 },
        ])
        .execute();

    const props = (await actingAs(user).withSession({ 'auth.password_confirmed_at': Math.floor(Date.now() / 1000) }).get(route('security.edit'))).assertOk().inertiaPage().props;

    expect(Object.fromEntries(Object.keys(fixture).map((k) => [k, props[k]]))).toEqual(fixture);
    expect(Object.keys(fixture).filter((k) => !(k in props))).toEqual([]);
});
