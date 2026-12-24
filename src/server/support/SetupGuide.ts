/**
 * App\Support\SetupGuide (app/Support/SetupGuide.php): the first steps a workspace
 * takes, shown in the sidebar (sidebar()) and on the setup page (for()).
 */
import { sql } from 'kysely';
import { db, driver } from '@/server/db';
import { __ } from '@/server/laravel/translator';
import { Edition } from '@/server/support/Edition';
import { extensions } from '@/server/support/Extensions/Extensions';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';

export interface SetupStep {
    key: string;
    title: string;
    body: string;
    href: string;
    done: boolean;
}
export interface SetupGroup {
    key: string;
    title: string;
    locked: string | null;
    steps: SetupStep[];
}
export interface Guide {
    percent: number;
    groups: SetupGroup[];
}

function t(text: string): string {
    return __(text);
}

function step(key: string, title: string, body: string, href: string, done: boolean): SetupStep {
    return { key, title: t(title), body: t(body), href, done };
}

interface Summary {
    machines: number;
    backedUp: number;
    hasMonitor: boolean;
    members: number;
    hasInvitation: boolean;
    hidden: boolean;
}

/** What the steps ask of the database, in one query: the sidebar shows the guide on every page. */
async function summaryOf(workspace: Workspace, user: User): Promise<Summary> {
    const { rows } = await sql<Record<string, unknown>>`select
        (select count(*) from machines where workspace_id = ${workspace.id}) as machines,
        (select count(last_backup_at) from machines where workspace_id = ${workspace.id}) as backed_up,
        exists(select 1 from monitors where workspace_id = ${workspace.id}) as has_monitor,
        (select count(*) from user_workspace where workspace_id = ${workspace.id}) as members,
        exists(select 1 from workspace_invitations where workspace_id = ${workspace.id}) as has_invitation,
        exists(select 1 from user_workspace where workspace_id = ${workspace.id} and user_id = ${user.id} and onboarding_dismissed_at is not null) as hidden`.execute(db());
    const row = rows[0];

    // exists() is a boolean on PostgreSQL and a number on SQLite and MySQL.
    return {
        machines: Number(row.machines),
        backedUp: Number(row.backed_up),
        hasMonitor: Number(row.has_monitor) > 0,
        members: Number(row.members),
        hasInvitation: Number(row.has_invitation) > 0,
        hidden: Number(row.hidden) > 0,
    };
}

export const SetupGuide = {
    async for(workspace: Workspace, user: User): Promise<Guide | null> {
        if (await SetupGuide.hidden(workspace, user)) return null;
        const guide = await SetupGuide.build(workspace, user);
        return SetupGuide.complete(guide) ? null : guide;
    },

    async sidebar(workspace: Workspace, user: User): Promise<{ guide: Guide | null; left: number }> {
        const summary = await summaryOf(workspace, user);
        const guide = await SetupGuide.build(workspace, user, summary);
        const left = guide.groups.flatMap((group) => group.steps).filter((s) => !s.done).length;
        return {
            guide: left === 0 || summary.hidden ? null : guide,
            left,
        };
    },

    async hidden(workspace: Workspace, user: User): Promise<boolean> {
        const row = await db()
            .selectFrom('user_workspace')
            .select('user_id')
            .where('workspace_id', '=', workspace.id)
            .where('user_id', '=', user.getKey() as number)
            .where('onboarding_dismissed_at', 'is not', null)
            .executeTakeFirst();
        return row !== undefined;
    },

    complete(guide: { percent: number }): boolean {
        return guide.percent === 100;
    },

    async build(workspace: Workspace, user: User, summary?: Summary): Promise<Guide> {
        summary ??= await summaryOf(workspace, user);
        const hasMachine = summary.machines > 0;

        const groups: SetupGroup[] = [
            {
                key: 'connect',
                title: t('Connect your servers'),
                locked: null,
                steps: [
                    step('machine', 'Connect a machine', 'Bring a VPS from any provider. What’s already running stays put.', workspace.url('machines'), hasMachine),
                    step('service', 'Adopt or deploy a service', 'Pick up the apps already on it, or ship a new one.', workspace.url('services'), hasMachine && (await SetupGuide.managesAService(workspace))),
                ],
            },
            {
                key: 'safe',
                title: t('Keep it running'),
                locked: null,
                steps: [
                    step('monitor', 'Add a monitor', 'Hear about it when a site or port stops answering.', workspace.url('monitors'), summary.hasMonitor),
                    step('backups', 'Back up a machine', 'So a bad deploy is one click to undo.', workspace.url('backups'), summary.backedUp > 0),
                ],
            },
            {
                key: 'team',
                title: t('Bring your team'),
                locked: null,
                steps: [
                    step(
                        'members',
                        'Invite a teammate',
                        'Share the workspace, with a role each.',
                        workspace.url('settings/members'),
                        summary.members > 1 || summary.hasInvitation,
                    ),
                    step(
                        'security',
                        'Turn on two-factor',
                        'Or add a passkey and sign in with it.',
                        workspace.url('settings/security'),
                        user.hasEnabledTwoFactorAuthentication() || (await user.passkeys().exists()),
                    ),
                ],
            },
        ];

        const upgrade = extensions().upgradeLink();
        if (upgrade !== null && !Edition.selfHosted()) {
            groups.push({
                key: 'plan',
                title: t('Choose a plan'),
                locked: hasMachine ? null : t('Unlocks once a machine is connected'),
                steps: [step('plan', 'Pick a plan', 'Priced by how many machines you connect.', upgrade.path(workspace), workspace.plan != null)],
            });
        }

        const steps = groups.flatMap((group) => group.steps);
        const done = steps.filter((s) => s.done).length;

        return { percent: Math.floor((done / steps.length) * 100), groups };
    },

    async managesAService(workspace: Workspace): Promise<boolean> {
        // A scan can be megabytes: only the ones that could match are read, a hundred at a time.
        const like = driver() === 'pgsql' ? sql`inventory::text like ${'%"managed"%'}` : sql`inventory like ${'%"managed"%'}`;
        for await (const machine of workspace.machines().whereNotNull('inventory').whereRaw(like).select('id', 'inventory').lazy(100)) {
            const inventory = machine.inventory as Record<string, unknown> | null;
            const services = inventory !== null && typeof inventory === 'object' ? (inventory.services ?? []) : [];
            for (const service of Array.isArray(services) ? services : typeof services === 'object' && services !== null ? Object.values(services) : []) {
                if (service !== null && typeof service === 'object' && ((service as { details?: Record<string, unknown> }).details ?? {})?.managed === 'true') return true;
            }
        }
        return false;
    },
};
