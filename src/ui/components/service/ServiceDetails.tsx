/** resources/js/components/service/ServiceDetails.vue */
import type { Service, ServiceStat } from '@/ui/components/machines/serviceFormat';
import { restartPolicy } from '@/ui/components/service/serviceTypes';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

type Props = {
    service: Service & { managed: boolean };
    stats: ServiceStat | null;
};

type Row = {
    key: string;
    label: string;
    value: string;
    mono?: boolean;
    wide?: boolean;
    warn?: boolean;
};

export default function ServiceDetails({ service: s, stats }: Props) {
    const rows: Row[] = [
        { key: 'key', label: trans('Key'), value: s.key, mono: true },
        {
            key: 'managed',
            label: trans('Managed by ServerOS'),
            value: s.managed ? (s.origin === 'created' ? trans('Yes, ServerOS created it') : trans('Yes, adopted')) : trans('No, discovered only'),
        },
        {
            key: 'started',
            label: trans('Started'),
            value: stats?.startedAt ? new Date(stats.startedAt * 1000).toLocaleString() : trans('Unknown'),
        },
        {
            key: 'processes',
            label: trans('Processes'),
            value: stats?.pids != null ? String(stats.pids) : trans('Unknown'),
        },
        {
            key: 'manager',
            label: trans('Runs under'),
            value: `${s.manager} · ${s.kind}`,
        },
    ];
    if (s.details?.image) {
        rows.push({
            key: 'image',
            label: trans('Image'),
            value: s.details.image,
            mono: true,
        });
    }
    if (s.details?.compose_project) {
        rows.push({
            key: 'compose',
            label: trans('Compose project'),
            value: s.details.compose_project,
            mono: true,
        });
    }
    if (s.details?.restart_policy) {
        rows.push({
            key: 'policy',
            label: trans('Restart policy'),
            value: restartPolicy(s.details.restart_policy),
        });
    }
    rows.push(
        {
            key: 'version',
            label: trans('Version'),
            value: s.version || trans('Unknown'),
        },
        {
            key: 'user',
            label: trans('Runs as'),
            value: s.user || trans('Unknown'),
        },
        {
            key: 'ports',
            label: trans('Ports'),
            value: s.ports.length ? s.ports.join(', ') : trans('None'),
            mono: true,
        },
        {
            key: 'capabilities',
            label: trans('Capabilities'),
            value: s.capabilities?.join(', ') || trans('Observation only'),
        },
        {
            key: 'dir',
            label: trans('Working directory'),
            value: s.working_dir || trans('Unknown'),
            mono: true,
            wide: true,
        },
        {
            key: 'exec',
            label: trans('Executable'),
            value: s.exec || trans('Unknown'),
            mono: true,
            wide: true,
        },
    );
    if (s.config_paths?.length) {
        rows.push({
            key: 'config',
            label: trans('Config files'),
            value: s.config_paths.join(', '),
            mono: true,
            wide: true,
        });
    }
    if (s.details?.warning) {
        rows.push({
            key: 'warning',
            label: trans('Heads up'),
            value: s.details.warning,
            wide: true,
            warn: true,
        });
    }

    return (
        <dl className="dash-card grid shrink-0 gap-x-6 gap-y-4 border-edge-strong! p-[18px] text-[13px]/5 sm:grid-cols-2 lg:grid-cols-3">
            {rows.map((row) => (
                <div key={row.key} className={cn('flex min-w-0 flex-col gap-0.5', row.wide && 'sm:col-span-2 lg:col-span-3')}>
                    <dt className={row.warn ? 'text-status-pending' : 'text-fg-muted'}>{row.label}</dt>
                    <dd className={cn('break-all text-fg-secondary', row.mono && 'font-ui-mono text-[12px]/5')} suppressHydrationWarning={row.key === 'started'}>
                        {row.value}
                    </dd>
                </div>
            ))}
        </dl>
    );
}
