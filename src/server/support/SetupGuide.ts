/**
 * App\Support\SetupGuide (app/Support/SetupGuide.php): the first steps a workspace
 * takes, shown in the sidebar (sidebar()) and on the setup page (for()).
 */
import { db } from '@/server/db';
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

export const SetupGuide = {
    async for(workspace: Workspace, user: User): Promise<Guide | null> {
        if (await SetupGuide.hidden(workspace, user)) return null;
        const guide = await SetupGuide.build(workspace, user);
        return SetupGuide.complete(guide) ? null : guide;
    },

    async sidebar(workspace: Workspace, user: User): Promise<{ guide: Guide | null; left: number }> {
        const guide = await SetupGuide.build(workspace, user);
        const left = guide.groups.flatMap((group) => group.steps).filter((s) => !s.done).length;
        return {
            guide: left === 0 || (await SetupGuide.hidden(workspace, user)) ? null : guide,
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

    async build(workspace: Workspace, user: User): Promise<Guide> {
        const machines = (await db()
            .selectFrom('machines')
            .select((eb) => [
                eb.fn.countAll().as('machines'),
                eb.fn.coalesce(eb.fn.sum('services_count'), eb.val(0)).as('services'),
                eb.fn.count('last_backup_at').as('backed_up'),
            ])
            .where('workspace_id', '=', workspace.id)
            .executeTakeFirst()) as { machines: number | string | bigint; services: number | string | bigint; backed_up: number | string | bigint } | undefined;
        const hasMachine = Number(machines?.machines ?? 0) > 0;

        const groups: SetupGroup[] = [
            {
                key: 'connect',
                title: t('Connect your servers'),
                locked: null,
                steps: [
                    step('machine', 'Connect a machine', 'Bring a VPS from any provider. What’s already running stays put.', workspace.url('machines'), hasMachine),
                    step('service', 'Adopt or deploy a service', 'Pick up the apps already on it, or ship a new one.', workspace.url('services'), await SetupGuide.managesAService(workspace)),
                ],
            },
            {
                key: 'safe',
                title: t('Keep it running'),
                locked: null,
                steps: [
                    step('monitor', 'Add a monitor', 'Hear about it when a site or port stops answering.', workspace.url('monitors'), await workspace.monitors().exists()),
                    step('backups', 'Back up a machine', 'So a bad deploy is one click to undo.', workspace.url('backups'), Number(machines?.backed_up ?? 0) > 0),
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
                        (await workspace.members().count()) > 1 || (await workspace.invitations().exists()),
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
        for (const machine of await workspace.machines().whereNotNull('inventory').select('inventory').get()) {
            const inventory = machine.inventory as Record<string, unknown> | null;
            const services = inventory !== null && typeof inventory === 'object' ? (inventory.services ?? []) : [];
            for (const service of Array.isArray(services) ? services : typeof services === 'object' && services !== null ? Object.values(services) : []) {
                if (service !== null && typeof service === 'object' && ((service as { details?: Record<string, unknown> }).details ?? {})?.managed === 'true') return true;
            }
        }
        return false;
    },
};
