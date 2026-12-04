/** resources/js/components/home/HomeBackups.vue */
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import HomeGraph from '@/ui/components/home/HomeGraph';
import type { GraphChip } from '@/ui/components/home/HomeGraph';
import type { HomeBackups as Backups } from '@/ui/components/home/home';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import backupsRoutes from '@/ui/routes/workspace/backups';
import machinesRoutes from '@/ui/routes/workspace/machines';

function clock(iso: string): string {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

function when(iso: string): string {
    const at = new Date(iso);
    const today = new Date();
    const yesterday = new Date();
    yesterday.setDate(today.getDate() - 1);
    const time = clock(iso);
    if (at.toDateString() === today.toDateString()) {
        return trans('today at :time', { time });
    }
    if (at.toDateString() === yesterday.toDateString()) {
        return trans('yesterday at :time', { time });
    }

    return trans('on :date at :time', { date: at.toLocaleDateString([], { day: 'numeric', month: 'short' }), time });
}

export default function HomeBackups({ backups }: { backups: Backups }) {
    const page = usePage<{ workspace: { slug: string } }>();
    // Times are in the viewer's time zone, which only the browser knows.
    const mounted = useMounted();
    const slug = page.props.workspace.slug;
    const backupsHref = onWorkspace(backupsRoutes.index(slug)).url;

    const meta = (() => {
        const { failed, covered, machines } = backups;
        if (failed > 0) {
            return { text: trans(':count failed', { count: String(failed) }), tone: 'text-[#b7791f] dark:text-[#f5a833]' };
        }
        if (covered === 0) return { text: trans('off'), tone: '' };

        return { text: covered < machines ? trans(':count not backed up', { count: String(machines - covered) }) : trans('all backed up'), tone: '' };
    })();

    const schedules: Record<string, string> = {
        daily: trans('Daily'),
        weekly: trans('Weekly'),
    };

    const center: GraphChip = {
        key: 'run',
        label: backups.lastRunAt ? (mounted ? clock(backups.lastRunAt) : '') : backups.schedule ? schedules[backups.schedule] : trans('Off'),
        icon: 'archive',
        href: backupsHref,
    };

    const left: GraphChip[] = backups.sources.map((machine) => ({
        key: machine.id,
        label: machine.name,
        icon: machine.database ? 'database-fill' : 'machines-fill',
        href: onWorkspace(machinesRoutes.show({ workspace: slug, machine: machine.id })).url,
    }));

    const right: GraphChip[] = backups.destinations.map((destination) => ({
        key: destination.id,
        label: destination.name,
        logo: destination.logo,
        icon: 'upload-fill',
        href: backupsHref,
    }));

    const summary = (() => {
        const { covered, machines, lastRunAt, failed } = backups;
        if (covered === 0) return trans('No machine is backed up yet.');
        const share = trans(':covered of :machines machines backed up.', { covered: String(covered), machines: String(machines) });
        if (!lastRunAt || !mounted) return share;
        const run =
            failed > 0 ? trans('Last run :when, :failed failed.', { when: when(lastRunAt), failed: String(failed) }) : trans('Last run :when.', { when: when(lastRunAt) });

        return `${share} ${run}`;
    })();

    const graphLabel = trans(':sources back up to :destinations', {
        sources: backups.sources.map((machine) => machine.name).join(', '),
        destinations: backups.destinations.map((d) => d.name).join(', '),
    });

    return (
        <DashTray icon="upload-fill" title={trans('Backups')} meta={<span className={meta.tone}>{meta.text}</span>}>
            <div className="flex justify-center overflow-hidden">
                <HomeGraph left={left} center={center} right={right} leftGap={24} rightGap={40} label={backups.covered === 0 ? summary : graphLabel} />
            </div>
            <div className="flex items-center gap-3 border-t-[0.5px] border-[#e3e3e3] py-3 pr-3 pl-4 dark:border-[#2a2a2a]">
                <p className="min-w-0 grow text-[13px]/5 tracking-[-0.005em] text-fg-secondary">{summary}</p>
                <DashButton size="sm" href={backupsHref} label={backups.covered === 0 ? trans('Set up') : trans('Open')} />
            </div>
        </DashTray>
    );
}
