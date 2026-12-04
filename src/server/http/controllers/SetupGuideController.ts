/**
 * App\Http\Controllers\SetupGuideController (app/Http/Controllers/SetupGuideController.php):
 * the setup guide page, with what each done step got done.
 *
 *   __invoke  GET  {workspace}/setup  workspace.setup  (workspace/SetupGuide)
 */
import { Plan } from '@/server/enums/Plan';
import type { Carbon } from '@/server/laravel/carbon';
import { config } from '@/server/laravel/config';
import { __, transChoice, type Replace } from '@/server/laravel/translator';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { SetupGuide } from '@/server/support/SetupGuide';
import { inertia } from '../inertia';
import type { Handler } from '../types';

const LOGOS = 40;

interface Logo {
    name: string;
    icon: string | null;
}
interface Result {
    summary: string | null;
    logos: Logo[];
    people?: { name: string; avatar: string | null }[];
}

const t = (text: string, replace: Replace = {}): string => __(text, replace);

function interval(seconds: number | null): string {
    if (seconds === null) return '';
    if (seconds === 60) return t('checked every minute');
    if (seconds % 60 === 0) return t('checked every :count minutes', { count: Math.trunc(seconds / 60) });
    return t('checked every :count seconds', { count: seconds });
}

/** PHP trim($text, ', '). */
function trimCommas(text: string): string {
    return text.replace(/^[, ]+|[, ]+$/g, '');
}

async function results(workspace: Workspace, user: User): Promise<Record<string, Result>> {
    const machines = await workspace.machines().get();
    const services = [];
    for (const machine of await workspace.countedMachines().get()) {
        for (const service of await AppReleases.visible(machine)) {
            if ((service as Record<string, unknown>).hidden !== true) services.push(service as Record<string, unknown>);
        }
    }
    const running = services.filter((service) => (service.status ?? null) === 'running').length;
    const intervals = [...new Set((await workspace.monitors().pluck<number>('interval_seconds')).map(Number))];
    const monitors = await workspace.monitors().count();
    const backups = machines.map((m) => m.last_backup_at as Carbon | null).filter((at): at is Carbon => at !== null && at !== undefined);
    const lastBackup = backups.length === 0 ? null : backups.reduce((a, b) => (b.getTime() > a.getTime() ? b : a));
    const members = await workspace.members().orderBy('user_workspace.created_at').get();
    const invited = await workspace.invitations().count();

    // countBy('provider')->sortDesc()->keys()
    const byProvider = new Map<string, number>();
    for (const machine of machines) byProvider.set(String(machine.provider), (byProvider.get(String(machine.provider)) ?? 0) + 1);
    const providers = [...byProvider.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);

    const serviceLogos: Logo[] = [];
    const seen = new Set<string>();
    for (const service of services) {
        const details = (service.details ?? {}) as Record<string, unknown>;
        const name = `${String(service.name ?? '')} ${String(details.image ?? '')}`.trim();
        if (seen.has(name)) continue;
        seen.add(name);
        serviceLogos.push({ name, icon: typeof service.icon === 'string' ? service.icon : null });
        if (serviceLogos.length >= LOGOS) break;
    }

    const memberCount = transChoice(':count member|:count members', members.length);
    const plan = workspace.effectivePlan();
    const security = user.hasEnabledTwoFactorAuthentication() ? t('Two-factor is on') : (await user.passkeys().exists()) ? t('You sign in with a passkey') : null;

    return {
        machine: {
            summary: transChoice(':count machine connected|:count machines connected', machines.length),
            logos: providers.slice(0, 3).map((name) => ({ name, icon: null })),
        },
        service: {
            summary: transChoice(':count service running|:count services running', running),
            logos: serviceLogos,
        },
        monitor: {
            summary: monitors === 0 ? null : trimCommas(transChoice(':count monitor|:count monitors', monitors) + ', ' + interval(intervals.length === 1 ? intervals[0] : null)),
            logos: [],
        },
        backups: {
            summary: lastBackup === null ? null : t('Last backup :time', { time: lastBackup.diffForHumans() }),
            logos: [],
        },
        members: {
            summary: invited > 0 ? t(':members, :invited', { members: memberCount, invited: t(':count invited', { count: invited }) }) : memberCount,
            logos: [],
            people: members.slice(0, 3).map((member) => ({ name: member.name, avatar: member.avatar })),
        },
        security: { summary: security, logos: [] },
        plan: {
            summary: plan === null ? null : t('On the :plan plan', { plan: Plan.label(plan) }),
            logos: [],
        },
    };
}

export const __invoke: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>()!;

    return inertia('workspace/SetupGuide', {
        workspace: await workspace.toPageProps(),
        guide: await SetupGuide.build(workspace, user),
        hidden: await SetupGuide.hidden(workspace, user),
        results: () => results(workspace, user),
        discordUrl: config('serveros.brand.discord_url'),
    });
};
