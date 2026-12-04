/**
 * The Fortify pages' own props, checked against PHP (fixtures from
 * port/oracle/probes/FortifyFlowsProbeTest.php): sign-up, forgot and reset password,
 * verify email, and the confirmed-password status endpoint.
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { UserFactory } from '@tests/factories';
import { actingAs, freezeTime, get, getJson, withSession } from '@tests/harness';
import { now } from '@/server/laravel/clock';

const fixtures = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../fixtures/fortify/page_props.json'), 'utf8')) as Record<string, Record<string, unknown>>;

const pageOwn = (props: Record<string, unknown>, keys: string[]) => Object.fromEntries(keys.filter((k) => k in props).map((k) => [k, props[k]]));

const REGISTER_KEYS = ['passwordRules', 'workspaceDomain', 'oauthProviders', 'googleClientId', 'turnstileSiteKey', 'selfHosted', 'inviteOnly'];

test('the sign-up page has the props PHP gives it', async () => {
    const props = (await get('/register')).assertOk().inertiaPage().props as Record<string, unknown>;
    expect(pageOwn(props, REGISTER_KEYS)).toEqual(fixtures.register);
});

test('the forgot-password page has the props PHP gives it', async () => {
    const props = (await get('/forgot-password')).assertOk().inertiaPage().props as Record<string, unknown>;
    expect(pageOwn(props, ['status'])).toEqual(fixtures.forgot_password);
});

test('the reset-password page has the props PHP gives it', async () => {
    const props = (await get('/reset-password/abc123?email=sam%40example.com')).assertOk().inertiaPage().props as Record<string, unknown>;
    expect(pageOwn(props, ['email', 'token', 'passwordRules'])).toEqual(fixtures.reset_password);
});

test('the verify-email page has the props PHP gives it', async () => {
    const user = await UserFactory.new().unverified().create();
    const props = (await actingAs(user).get('/email/verify')).assertOk().inertiaPage().props as Record<string, unknown>;
    expect(pageOwn(props, ['status'])).toEqual(fixtures.verify_email);
});

test('the confirmed-password status answers like PHP', async () => {
    const user = await UserFactory.new().unverified().create();
    freezeTime();
    actingAs(user);
    withSession({ 'auth.password_confirmed_at': now().getTimestamp() - 5 });
    const response = await getJson('/user/confirmed-password-status');
    expect({ json: response.json(), retry: response.headers.get('X-Retry-After'), status: response.status }).toEqual(fixtures.confirmed_status);
});
