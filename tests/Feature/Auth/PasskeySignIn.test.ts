/** tests/Feature/Auth/PasskeySignInTest.php. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { Auth } from '@/server/auth';
import { runScoped, setScoped } from '@/server/context';
import { Event } from '@/server/events';
import { PasskeyVerified } from '@/server/events/framework';
import { Cookie } from '@/server/http/cookies';
import { WORKSPACE_TWO_FACTOR_TOAST } from '@/server/http/middleware/app/workspaceSignIn';
import { Request } from '@/server/http/Request';
import { Passkey } from '@/server/models/Passkey';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { GoogleTeamAccess } from '@/server/support/Auth/GoogleTeamAccess';
import { PasskeySignIn } from '@/server/support/Auth/PasskeySignIn';
import { UserFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, assertAuthenticatedAs, flushSession, get, testSession, withCookie } from '@tests/harness';

const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

async function passkeyOnlyMember(): Promise<[Workspace, User, Passkey, string]> {
    const workspace = await WorkspaceFactory.new().create({ require_two_factor: true });
    const sam = await UserFactory.new().create({ remember_token: 'r'.repeat(60) });
    await workspace.members().attach(sam.id, { role: 'admin' });
    const passkey = await Passkey.query().forceCreate({ user_id: sam.id, name: 'Laptop', credential_id: 'abc', credential: [] });

    return [workspace, sam, passkey, workspace.url() + '/machines'];
}

function recallerFor(user: User): string {
    return `${user.id}|${String(user.remember_token)}|${String(user.password)}`;
}

/**
 * A plain PHP test runs code with the app's request() in place (session and acting user).
 * Here that request has to be made: the test session, signed in as the acting user. The
 * session is saved after, as at the end of a request: the harness's test session keeps its
 * id, so the next request merges the stored payload back over it (shallowly).
 */
async function asAppRequest(user: User, fn: () => Promise<unknown>): Promise<void> {
    const req = new Request('https://serveros.test/');
    req.setSession(testSession());
    req.setUserResolver(() => user);
    await runScoped(async () => {
        setScoped('request', req);
        await fn();
    });
    await testSession().save();
}

test('confirming with a passkey counts as two-factor for the rest of the session', async () => {
    const [workspace, sam, passkey, machines] = await passkeyOnlyMember();

    (await actingAs(sam).withSession({ [GoogleTeamAccess.VIA]: 'password' }).get(machines)).assertRedirect('https://' + workspace.host() + '/user/confirm-password');

    actingAs(sam);
    await asAppRequest(sam, () => Event.dispatch(new PasskeyVerified(sam, passkey)));
    expect(testSession().get(PasskeySignIn.VERIFIED)).toBe(sam.id);
    (await get(machines)).assertOk();
    expect(testSession().get(GoogleTeamAccess.VIA)).toBe('password');
});

test('someone else’s passkey check doesn’t count for the signed-in person', async () => {
    const [, sam, , machines] = await passkeyOnlyMember();
    const other = await UserFactory.new().create();
    const theirs = await Passkey.query().forceCreate({ user_id: other.id, name: 'Phone', credential_id: 'def', credential: [] });

    actingAs(sam).withSession({ [GoogleTeamAccess.VIA]: 'password' });
    await asAppRequest(sam, () => Event.dispatch(new PasskeyVerified(other, theirs)));

    expect(testSession().get(PasskeySignIn.VERIFIED, null)).toBeNull();
    (await get(machines)).assertRedirect();
});

test('a passkey sign-in with remember me is remembered for that remember cookie only', async () => {
    const [, sam] = await passkeyOnlyMember();
    const guard = Auth.guard('web');

    Cookie.queue(Cookie.make(guard.getRecallerName(), recallerFor(sam), 60 * 24 * 400));
    PasskeySignIn.signedIn(sam, 'passkey');
    const kept = JSON.parse(String(Cookie.queued(PasskeySignIn.COOKIE)!.value));
    expect(kept).toEqual({ user: sam.id, recaller: sha256(recallerFor(sam)) });
    expect(Cookie.queued(PasskeySignIn.COOKIE)!.httpOnly !== false).toBe(true);

    PasskeySignIn.signedIn(sam, 'password');
    expect(Cookie.queued(PasskeySignIn.COOKIE)!.minutes ?? 0).toBeLessThan(0);
});

test('when remember me signs someone back in, a passkey sign-in from that device still counts', async () => {
    const [, sam, , machines] = await passkeyOnlyMember();
    const recaller = Auth.guard('web').getRecallerName();
    const kept = JSON.stringify({ user: sam.id, recaller: sha256(recallerFor(sam)) });

    (await withCookie(recaller, recallerFor(sam)).withCookie(PasskeySignIn.COOKIE, kept).get(machines)).assertOk();
    await assertAuthenticatedAs(sam);
});

test('remember me alone, or a passkey cookie for another remember cookie, doesn’t count', async () => {
    const [workspace, sam, , machines] = await passkeyOnlyMember();
    const recaller = Auth.guard('web').getRecallerName();

    (await withCookie(recaller, recallerFor(sam)).get(machines)).assertRedirect('https://' + workspace.host() + '/user/confirm-password');

    Auth.forgetTestUser();
    flushSession();
    const stale = JSON.stringify({ user: sam.id, recaller: sha256('an|older|cookie') });
    (await withCookie(recaller, recallerFor(sam)).withCookie(PasskeySignIn.COOKIE, stale).get(machines)).assertRedirect('https://' + workspace.host() + '/user/confirm-password');
});

test('the toast saying why names itself, so the confirm page can close it once you’ve confirmed', async () => {
    const [workspace, sam, , machines] = await passkeyOnlyMember();

    (await actingAs(sam).withSession({ [GoogleTeamAccess.VIA]: 'password' }).get(machines))
        .assertRedirect('https://' + workspace.host() + '/user/confirm-password')
        .assertInertiaFlash('toast.id', WORKSPACE_TWO_FACTOR_TOAST)
        .assertInertiaFlash('toast.type', 'error');

    // resource_path('js/pages/auth/ConfirmPassword.vue') in PHP; the React page here.
    const page = path.resolve(__dirname, '../../../src/ui/pages/auth/ConfirmPassword.tsx');
    expect(fs.readFileSync(page, 'utf8')).toContain(`toast.dismiss('${WORKSPACE_TWO_FACTOR_TOAST}')`);
});

