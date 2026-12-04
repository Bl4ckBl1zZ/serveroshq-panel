import { afterEach, describe, expect, it } from 'vitest';
import { Auth } from '@/server/auth';
import { can, Gate, GateResponse } from '@/server/auth/gate';
import { AuthorizationException } from '@/server/http/responses';
import { registerPolicies } from '@/server/policies';
import { db } from '@/server/db';
import { Workspace, makeUser } from './support';

afterEach(() => {
    Gate.flush();
    registerPolicies();
    Auth.forgetTestUser();
});

describe('gate and policies', () => {
    it('defines abilities, denies guests unless allowed, and runs before/after hooks', async () => {
        const user = await makeUser();
        Gate.define('edit', (u, n: number) => u.id === n);
        Gate.define('peek', () => true, { allowGuests: true });
        expect(await Gate.forUser(user).allows('edit', user.id)).toBe(true);
        expect(await Gate.forUser(user).denies('edit', 0)).toBe(true);
        expect(await Gate.forUser(null).allows('edit', 0)).toBe(false);
        expect(await Gate.forUser(null).allows('peek')).toBe(true);
        expect(await Gate.forUser(user).allows('undefined-ability')).toBe(false);
        Gate.before((u, ability) => (ability === 'edit' ? true : null));
        expect(await Gate.forUser(user).allows('edit', 0)).toBe(true);
    });

    it('authorize throws with the response message and status', async () => {
        Auth.actingAs(await makeUser());
        Gate.define('hidden', () => GateResponse.denyAsNotFound('Nothing here.'));
        Gate.define('nope', () => GateResponse.deny('No way.'));
        await expect(Gate.authorize('nope')).rejects.toMatchObject({ message: 'No way.', status: 403 });
        await expect(Gate.authorize('hidden')).rejects.toBeInstanceOf(AuthorizationException);
        await expect(Gate.authorize('hidden')).rejects.toMatchObject({ status: 404 });
    });

    it('viewAdmin needs an admin with a verified email and two-factor', async () => {
        const admin = await makeUser({ is_admin: true, two_factor_confirmed_at: new Date() });
        const no2fa = await makeUser({ is_admin: true });
        expect(await can(admin, 'viewAdmin')).toBe(true);
        expect(await can(admin, 'viewPulse')).toBe(true);
        expect(await can(no2fa, 'viewAdmin')).toBe(false);
    });

    it('WorkspacePolicy asks the workspace role', async () => {
        const owner = await makeUser();
        const member = await makeUser();
        const viewer = await makeUser();
        await db().insertInto('workspaces').values({ owner_id: owner.id, name: 'Acme', slug: 'acme' }).execute();
        const ws = (await Workspace.query().where('slug', 'acme').first())!;
        for (const [u, role] of [[owner, 'owner'], [member, 'member'], [viewer, 'viewer']] as const) {
            await db().insertInto('user_workspace').values({ workspace_id: ws.getKey() as number, user_id: u.id, role }).execute();
        }
        expect(await can(owner, 'manageBilling', ws)).toBe(true);
        expect(await can(owner, 'delete', ws)).toBe(true);
        expect(await can(member, 'manageMachines', ws)).toBe(true);
        expect(await can(member, 'manage-settings', ws)).toBe(false);
        expect(await can(viewer, 'view', ws)).toBe(true);
        expect(await can(viewer, 'manageMachines', ws)).toBe(false);
        expect(await can(await makeUser(), 'view', ws)).toBe(false);
    });
});
