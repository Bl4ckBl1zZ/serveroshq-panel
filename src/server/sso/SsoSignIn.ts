/**
 * App\Sso\SsoSignIn (app/Sso/SsoSignIn.php): who an identity provider's answer signs in. A
 * subject already linked to the connection is its account; otherwise an account with that email
 * is linked, unless it has a way in of its own (a password, two-factor, passkeys, a social login,
 * a workspace it owns, another connection), which first has to prove itself (SsoLinkRequired,
 * then link()). No account makes one. Then the person joins the workspace with the role their
 * groups map to (or the connection's default), and with Sync roles on, their role follows their
 * groups at every sign-in.
 */
import { sql } from 'kysely';
import { transaction } from '@/server/db';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { AccountEvent } from '@/server/models/AccountEvent';
import { Activity } from '@/server/models/Activity';
import { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import { WorkspaceJoinRequest } from '@/server/models/WorkspaceJoinRequest';
import { isUniqueViolation } from '@/server/support/Auth/GoogleTeamAccess';
import { WaysIn } from '@/server/support/Auth/WaysIn';
import { RoleChoice } from '@/server/support/Workspaces/RoleChoice';
import { GroupRoles } from './GroupRoles';
import { SsoIdentity } from './models/SsoIdentity';
import type { WorkspaceSsoConnection } from './models/WorkspaceSsoConnection';
import { SsoException } from './SsoException';
import { SsoLinkRequired } from './SsoLinkRequired';
import type { SsoProfile } from './SsoProfile';

const SUSPENDED = 'This account has been suspended. If you think that’s a mistake, email support@serveros.com.';

interface MemberPivot {
    role: string;
    custom_role_id: number | null;
}

async function workspaceOf(connection: WorkspaceSsoConnection): Promise<Workspace> {
    return connection.related<Workspace>('workspace');
}

export class SsoSignIn {
    static phpClass = 'App\\Sso\\SsoSignIn';

    static instance(): SsoSignIn {
        return app.make<SsoSignIn>(SsoSignIn.phpClass, () => new SsoSignIn());
    }

    async signIn(connection: WorkspaceSsoConnection, profile: SsoProfile): Promise<User> {
        await SsoSignIn.checkUsable(connection, profile);
        const user = await this.account(connection, profile);
        return this.admit(connection, user, profile);
    }

    async link(connection: WorkspaceSsoConnection, profile: SsoProfile, user: User, proof: string): Promise<User> {
        await SsoSignIn.checkUsable(connection, profile);
        if (Str.lower(user.email) !== profile.email) {
            throw new SsoException('That sign-in expired. Start again.', 'The account’s email changed while linking.');
        }
        if (user.suspended_at !== null && user.suspended_at !== undefined) throw new SsoException(SUSPENDED);

        const workspace = await workspaceOf(connection);
        await transaction(async () => {
            const taken = await connection.identities().where('subject', profile.subject).lockForUpdate().first();
            if (taken !== null && taken.user_id !== user.id) {
                throw new SsoException(`That sign-in is linked to a different ServerOS account. Ask an admin of ${workspace.name} for help.`);
            }
            if (taken === null && (await connection.identities().where('user_id', user.id).exists())) {
                throw SsoSignIn.linkedElsewhere(connection, workspace);
            }
            if (taken === null) {
                await SsoSignIn.createIdentity(connection, user, profile);
            }
        });

        await Activity.record(workspace, 'sso.identity_link', connection.name, null, user, { email: profile.email, proof });
        await AccountEvent.record(user, 'sso.linked', { connection: connection.name, workspace: workspace.name, proof });

        return this.admit(connection, user, profile);
    }

    static async needsProof(user: User, connection: WorkspaceSsoConnection): Promise<boolean> {
        return (
            (user.password_set_at !== null && user.password_set_at !== undefined) ||
            Boolean(user.is_admin) ||
            user.hasEnabledTwoFactorAuthentication() ||
            (await user.passkeys().exists()) ||
            (await user.socialAccounts().exists()) ||
            (await user.ownedWorkspaces().exists()) ||
            (await SsoIdentity.query().where('user_id', user.id).where('connection_id', '!=', connection.id).exists()) ||
            // Someone who already has more access here than the connection may give isn't handed over on its word alone.
            !(await connection.covers(await (await workspaceOf(connection)).permissionsOf(user)))
        );
    }

    private static async checkUsable(connection: WorkspaceSsoConnection, profile: SsoProfile): Promise<void> {
        const workspace = await workspaceOf(connection);
        if (!workspace.hasSso() || !connection.enabled || !connection.isConfigured()) {
            throw new SsoException(`SSO isn’t on for ${workspace.name} right now.`);
        }
        await SsoSignIn.checkDomain(connection, profile);
    }

    private async admit(connection: WorkspaceSsoConnection, user: User, profile: SsoProfile): Promise<User> {
        if (user.suspended_at !== null && user.suspended_at !== undefined) throw new SsoException(SUSPENDED);
        await this.membership(connection, user, profile);
        await connection.forceFill({ last_used_at: now() }).save();
        return user;
    }

    private static linkedElsewhere(connection: WorkspaceSsoConnection, workspace: Workspace): SsoException {
        return new SsoException(
            `Your ServerOS account is already linked to a different ${connection.name} sign-in. Ask an admin of ${workspace.name} for help.`,
            'The account is linked to another subject on this connection.',
        );
    }

    async preview(connection: WorkspaceSsoConnection, profile: SsoProfile): Promise<{ domainVerified: boolean; role: string; linked: boolean }> {
        const workspace = await workspaceOf(connection);
        const choice = (await GroupRoles.resolve(workspace, profile.groups)) ?? (await connection.defaultRole());
        return {
            domainVerified: await SsoSignIn.domainVerified(connection, profile),
            role: choice.label(),
            linked: await connection.identities().where('subject', profile.subject).exists(),
        };
    }

    static async domainVerified(connection: WorkspaceSsoConnection, profile: SsoProfile): Promise<boolean> {
        return profile.domain() !== '' && (await connection.servesEmail(profile.email));
    }

    static async checkDomain(connection: WorkspaceSsoConnection, profile: SsoProfile): Promise<void> {
        if (!(await SsoSignIn.domainVerified(connection, profile))) {
            const workspace = await workspaceOf(connection);
            const domains = (await connection.servedDomains()).join(', ');
            throw new SsoException(
                `${profile.email} isn’t on a domain ${connection.name} signs in for at ${workspace.name}, so it can’t sign in with SSO here.`,
                `Domains for this connection: ${domains !== '' ? domains : 'none'}.`,
            );
        }
    }

    private async account(connection: WorkspaceSsoConnection, profile: SsoProfile): Promise<User> {
        for (let attempt = 0; ; attempt++) {
            try {
                return await transaction(() => this.findOrLink(connection, profile));
            } catch (e) {
                if (!isUniqueViolation(e) || attempt > 0) throw e;
            }
        }
    }

    private async findOrLink(connection: WorkspaceSsoConnection, profile: SsoProfile): Promise<User> {
        const identity = await connection.identities().where('subject', profile.subject).first();
        if (identity !== null) {
            await identity.forceFill({ email: profile.email, last_login_at: now() }).save();
            return identity.related<User>('user');
        }

        let user = await User.query().whereRaw(sql`lower(email) = ${profile.email}`).first();
        if (user !== null && (user.email_verified_at === null || user.email_verified_at === undefined)) {
            await this.reclaim(connection, user);
        } else if (user !== null) {
            if (await connection.identities().where('user_id', user.id).exists()) {
                throw SsoSignIn.linkedElsewhere(connection, await workspaceOf(connection));
            }
            if (await SsoSignIn.needsProof(user, connection)) throw new SsoLinkRequired(user);
            // Nothing to prove with, so nothing else should be signed in to it either.
            await user.signOutEverywhere();
        }

        user ??= await this.createUser(profile);
        if ((user.email_verified_at === null || user.email_verified_at === undefined) && Str.lower(user.email) === profile.email) {
            await user.forceFill({ email_verified_at: now() }).save();
        }
        await SsoSignIn.createIdentity(connection, user, profile);
        return user;
    }

    private static async createIdentity(connection: WorkspaceSsoConnection, user: User, profile: SsoProfile): Promise<SsoIdentity> {
        return connection.identities().create({ user_id: user.id, subject: profile.subject, email: profile.email, last_login_at: now() }) as Promise<SsoIdentity>;
    }

    /**
     * An account on this address that never confirmed it. The company's identity provider, on a
     * domain the company proved, says who owns the address, so whoever set the account up loses
     * every way in to it (a password or passkey of theirs proves nothing about the address) and
     * the person signing in takes it over.
     */
    private async reclaim(connection: WorkspaceSsoConnection, user: User): Promise<void> {
        if (user.is_admin) {
            throw new SsoException('There’s already an account with this email, and its email was never confirmed. Confirm it from that account first, then sign in with SSO.');
        }

        await WaysIn.clear(user, 'sso', { password: true });
        await Activity.record(await workspaceOf(connection), 'sso.account_reclaimed', connection.name, null, user, { email: user.email });
    }

    private async createUser(profile: SsoProfile): Promise<User> {
        const user = await User.create({
            name: Str.limit(profile.name ?? Str.before(profile.email, '@'), 255, ''),
            email: profile.email,
            password: Str.random(64),
        });
        await user.forceFill({ email_verified_at: now(), signup_source: { source: 'sso' }, dashboard_design: User.NEW_ACCOUNT_DASHBOARD }).save();
        return user;
    }

    private async membership(connection: WorkspaceSsoConnection, user: User, profile: SsoProfile): Promise<void> {
        const workspace = await workspaceOf(connection);
        const choice = (await GroupRoles.resolve(workspace, profile.groups)) ?? (await connection.defaultRole());

        const member = await workspace.members().whereKey(user.id).first();
        const pivot = member === null ? null : ((member as unknown as { pivot?: MemberPivot }).pivot ?? null);
        if (pivot === null) {
            if (await workspace.joinRequests().where('user_id', user.id).where('state', WorkspaceJoinRequest.DENIED).exists()) {
                throw new SsoException(`You’re no longer in ${workspace.name}. Ask an admin there to invite you again.`);
            }

            if (!(await connection.covers(choice.permissions()))) {
                throw new SsoException(
                    `${connection.name} can’t add people to ${workspace.name} as ${choice.label()}. Ask an admin there to check the connection.`,
                    'The connection was set up by someone with less access than that role has. Someone with that access can turn it off and on again.',
                );
            }

            await transaction(async () => {
                await workspace.members().attach(user, { role: choice.role, custom_role_id: choice.custom?.id ?? null });
                for (const request of await workspace.joinRequests().where('user_id', user.id).scope('pending').get()) {
                    await request.decide(WorkspaceJoinRequest.APPROVED, null);
                }
            });
            await Activity.record(workspace, 'member.join', null, null, user, { role: choice.label(), via: 'sso', connection: connection.name });
            return;
        }

        if (!connection.sync_roles || workspace.owner_id === user.id || pivot.role === WorkspaceRole.Owner) return;
        const customRoleId = pivot.custom_role_id === null || pivot.custom_role_id === undefined ? null : Number(pivot.custom_role_id);
        if (choice.matches(pivot.role, customRoleId)) return;
        // Role sync moves nobody to or from a role with more access than the connection may give.
        if (!(await connection.covers(choice.permissions())) || !(await connection.covers(await workspace.permissionsOf(user)))) return;

        const from = await this.label(workspace, pivot.role, customRoleId);
        await workspace.members().updateExistingPivot(user.id, { role: choice.role, custom_role_id: choice.custom?.id ?? null });
        await Activity.record(workspace, 'member.role', null, null, user, { role: choice.label(), from, via: 'sso_sync' });
    }

    private async label(workspace: Workspace, role: string, customRoleId: number | null): Promise<string> {
        const custom = customRoleId === null ? null : ((await workspace.customRoles().find(customRoleId)) as WorkspaceCustomRole | null);
        if (custom !== null) return RoleChoice.of(WorkspaceRole.Viewer, custom).label();
        const known = WorkspaceRole.tryFrom(role);
        return known !== null ? WorkspaceRole.label(known) : role;
    }
}
