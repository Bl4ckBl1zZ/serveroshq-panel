/** resources/js/components/machines/TrafficSettings.vue */
import { LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import DashSwitch from '@/ui/components/dash/DashSwitch';
import DashTray from '@/ui/components/dash/DashTray';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import SettingsRow from '@/ui/components/machines/settings/SettingsRow';
import { describe, errorMessage, jobReason } from '@/ui/lib/errors';
import { fixed } from '@/ui/lib/formatting';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Link, router, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import trafficRoutes from '@/ui/routes/workspace/machines/traffic';

export type TrafficSettingsProps = {
    enabled: boolean;
    blocked: string | null;
    proxy: string | null;
    sites: number | null;
    existing: number | null;
    changing: string | null;
    error: string | null;
};

type SiteRow = {
    site: string;
    kind: 'app' | 'existing';
    name: string;
    server: string;
    container?: string | null;
    names: string[];
    logs: string[];
    shared: boolean;
    timed: boolean | null;
    catchAll?: boolean;
    unlogged?: 'off' | 'elsewhere' | null;
    url: string | null;
    requests: number;
    errors: number;
    clientErrors: number;
    visitors: number;
};

type Props = {
    machineId: number;
    machineName: string;
    traffic: TrafficSettingsProps;
    canManage: boolean;
};

function compact(value: number): string {
    if (value >= 1e6) return `${fixed(value / 1e6, 1)}M`;
    if (value >= 1e4) return `${Math.round(value / 1e3)}k`;
    if (value >= 1e3) return `${fixed(value / 1e3, 1)}k`;

    return String(Math.round(value));
}

function rate(part: number, whole: number): string {
    if (whole === 0) return '–';
    const p = (part / whole) * 100;
    if (p === 0) return '0%';
    if (p < 0.1) return '<0.1%';

    return `${p < 10 ? fixed(p, 1) : Math.round(p)}%`;
}

/** A row's second line: the app's domain, or the site's other names or its log. */
function detail(row: SiteRow): string {
    if (row.kind === 'app') return row.names[0] ?? trans('No domain');
    if (row.unlogged === 'off') return trans('Writes no access log');
    if (row.unlogged) return trans('Logs to syslog or the journal');
    if (row.shared) return row.names.join(', ');
    if (row.catchAll) return trans('Every host no other site answers');
    if (row.names.length > 1) return row.names.slice(1).join(', ');

    // The log's file name: the folder is on the site's own page.
    // The site's own log, not the copy with times ServerOS may have added.
    const own = row.logs.find((log) => !log.startsWith('/var/log/serveros-traffic/')) ?? row.logs[0];
    if (own === '/dev/stdout' || own === '/dev/stderr') {
        return trans('The container’s output');
    }

    return own?.split('/').pop() ?? '';
}

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

/** Jobs being followed, so a tray mounted again joins a follow that outlived the last one. */
const following = new Map<string, Promise<void>>();

export default function TrafficSettings({ machineId, machineName, traffic, canManage }: Props) {
    const page = usePage<{ workspace: { slug: string } }>();
    const slug = page.props.workspace.slug;

    const [on, setOn] = useState(traffic.enabled);
    const [busy, setBusyState] = useState(false);
    const busyNow = useRef(false);
    const [error, setError] = useState<string | null>(traffic.error);
    const [rows, setRows] = useState<SiteRow[] | null>(null);
    const poll = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const controller = useRef<AbortController | null>(null);
    const mounted = useRef(false);

    function setBusy(value: boolean): void {
        busyNow.current = value;
        setBusyState(value);
    }

    // The latest props, for the async code below (Vue read them live).
    const live = useRef({ traffic, machineName, slug });
    useEffect(() => {
        live.current = { traffic, machineName, slug };
    });

    async function loadSites(): Promise<void> {
        const { traffic: current, slug: workspace } = live.current;
        if (!current.enabled || current.blocked) {
            setRows(null);

            return;
        }
        controller.current?.abort();
        const own = new AbortController();
        controller.current = own;
        try {
            const response = await fetch(
                onWorkspace(
                    trafficRoutes.sites({
                        workspace,
                        machine: machineId,
                    }),
                ).url,
                {
                    credentials: 'same-origin',
                    headers: { Accept: 'application/json' },
                    signal: own.signal,
                },
            );
            if (!response.ok) return;
            const body = await response.json();
            setRows(Array.isArray(body.sites) ? (body.sites as SiteRow[]) : []);
        } catch {
            // The table is extra; the switch works without it.
        }
    }

    function follow(jobId: string, next: boolean): Promise<void> {
        const running = following.get(jobId);
        if (running) return running;
        let tries = 0;

        const followed = new Promise<void>((resolve, reject) => {
            const check = async () => {
                try {
                    const response = await fetch(
                        onWorkspace(
                            trafficRoutes.show({
                                workspace: live.current.slug,
                                machine: machineId,
                                job: jobId,
                            }),
                        ).url,
                        {
                            credentials: 'same-origin',
                            headers: { Accept: 'application/json' },
                        },
                    );
                    const job = await response.json();
                    if (job.state === 'succeeded') {
                        toast.success(
                            next
                                ? trans(':name counts traffic now. Each app’s Traffic tab shows it within a couple of minutes.', { name: live.current.machineName })
                                : trans(':name stopped counting traffic.', {
                                      name: live.current.machineName,
                                  }),
                        );
                        resolve();

                        return;
                    }
                    if (['failed', 'refused', 'timed_out', 'cancelled', 'stale'].includes(job.state)) {
                        reject(new Error(jobReason(job.error, trans('The machine didn’t change it. Try again.'))));

                        return;
                    }
                    if (++tries >= 90) {
                        reject(new Error(trans('The machine is taking a while. This shows the change once it’s done.')));

                        return;
                    }
                    poll.current = setTimeout(check, 1500);
                } catch (e) {
                    reject(e);
                }
            };
            poll.current = setTimeout(check, 1000);
        });
        following.set(jobId, followed);
        const done = () => following.delete(jobId);
        followed.then(done, done);

        return followed;
    }

    /** A failure shows in the tray, or as a toast once the tray is gone. */
    function failed(e: unknown): void {
        if (!mounted.current) toast.error(trans('That didn’t apply: :reason', { reason: errorMessage(e) }));
        setError(errorMessage(e));
    }

    const counted = traffic.sites === null && traffic.existing === null ? null : (traffic.sites ?? 0) + (traffic.existing ?? 0);

    useWatch(traffic, (next) => {
        if (busyNow.current) return;
        setOn(next.enabled);
        setError(next.error);
        void loadSites();
    });

    const restarts = traffic.proxy === null || traffic.proxy === 'Traefik';

    async function change(next: boolean): Promise<void> {
        if (busyNow.current) return;
        setBusy(true);
        setError(null);
        setOn(next);

        try {
            const response = await fetch(
                onWorkspace(
                    trafficRoutes.update({
                        workspace: slug,
                        machine: machineId,
                    }),
                ).url,
                {
                    method: 'PUT',
                    credentials: 'same-origin',
                    headers: {
                        Accept: 'application/json',
                        'Content-Type': 'application/json',
                        'X-CSRF-TOKEN': csrf(),
                    },
                    body: JSON.stringify({ enabled: next }),
                },
            );
            const body = await response.json().catch(() => ({}));
            if (response.status !== 202) {
                throw new Error(describe(response.status, body));
            }
            await follow(body.jobId, next);
        } catch (e) {
            setOn(!next);
            failed(e);
        } finally {
            setBusy(false);
            if (mounted.current) router.reload({ only: ['traffic'] });
        }
    }

    // Vue's onMounted / onBeforeUnmount. Leaving keeps following a change the
    // machine is making, so its result still shows.
    useEffect(() => {
        mounted.current = true;
        const start = setTimeout(() => {
            void loadSites();
            const { traffic: current } = live.current;
            if (!current.changing) return;
            setBusy(true);
            follow(current.changing, current.enabled)
                .catch((e) => {
                    setOn(!live.current.traffic.enabled);
                    failed(e);
                })
                .finally(() => {
                    setBusy(false);
                    if (mounted.current) router.reload({ only: ['traffic'] });
                });
        }, 0);

        return () => {
            mounted.current = false;
            clearTimeout(start);
            controller.current?.abort();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const hint =
        (traffic.existing !== null
            ? trans(
                  'Counts visits to the sites on :name from their access logs: the apps ServerOS runs, and the sites your own web servers serve, whose logs ServerOS only reads. Visitor IPs never leave the machine.',
                  { name: machineName },
              )
            : trans('Counts visits to the sites ServerOS runs on :name from the proxy’s access logs. Visitor IPs never leave the machine.', { name: machineName })) +
        (restarts ? ' ' + trans('On Traefik, switching it restarts the proxy, so sites blip for a second.') : '');

    return (
        <DashTray panelClass="gap-1 px-[18px] pt-3 pb-1" icon="activity-fill" title={trans('Traffic')}>
            <SettingsRow label={trans('Count traffic')} hint={hint}>
                <DashSwitch value={on} label={trans('Count traffic')} disabled={!canManage || busy || traffic.blocked !== null} onValueChange={(next) => void change(next)} />
            </SettingsRow>

            {traffic.blocked ? (
                <p className="py-2.5 text-[12px]/4 text-fg-muted">{traffic.blocked}</p>
            ) : busy ? (
                <p className="flex items-center gap-2 py-2.5 text-[12px]/4 text-fg-muted">
                    <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />
                    {on ? trans('Turning it on…') : trans('Turning it off…')}
                </p>
            ) : error ? (
                <p className="py-2.5 text-[12px]/4 text-status-down" role="alert">
                    {trans('That didn’t apply: :reason', { reason: error })}
                </p>
            ) : traffic.enabled && counted !== null && !rows?.length ? (
                <p className="py-2.5 text-[12px]/4 text-fg-muted">
                    {trans(counted === 1 ? 'Counting 1 site. Each app’s Traffic tab shows its visits.' : 'Counting :count sites. Each app’s Traffic tab shows its visits.', { count: String(counted) })}
                </p>
            ) : null}

            {traffic.enabled && !busy && !error && rows?.length ? (
                <>
                    {rows.map((row) => (
                        <SettingsRow
                            key={row.site}
                            labelSlot={
                                <>
                                    {row.url ? (
                                        <Link href={workspacePath(row.url)} className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary hover:underline" title={row.names.join(', ') || row.name}>
                                            {row.name}
                                        </Link>
                                    ) : (
                                        <span className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary" title={row.names.join(', ') || row.name}>
                                            {row.name}
                                        </span>
                                    )}
                                    <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-muted" title={detail(row)}>
                                        {detail(row)}
                                        {row.server ? ` · ${row.server}${row.container ? ' ' + trans('in :container', { container: row.container }) : ''}` : ''}
                                    </span>
                                </>
                            }
                        >
                            <span className="flex items-center gap-4 text-[12px]/4 whitespace-nowrap text-fg-muted tabular-nums">
                                <span>
                                    <span className="text-fg-secondary">{row.unlogged ? '–' : compact(row.requests)}</span> {trans('requests')}
                                </span>
                                <span className="max-sm:hidden">
                                    <span className={cn(!row.unlogged && row.requests > 0 && row.errors / row.requests >= 0.05 ? 'text-status-down' : 'text-fg-secondary')}>
                                        {row.unlogged ? '–' : rate(row.errors, row.requests)}
                                    </span>{' '}
                                    {trans('errors')}
                                </span>
                                <span>
                                    <span className="text-fg-secondary">{row.unlogged ? '–' : compact(row.visitors)}</span> {trans('visitors')}
                                </span>
                            </span>
                            {row.url ? (
                                <Link
                                    href={workspacePath(row.url)}
                                    className="flex size-6 items-center justify-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg-primary"
                                    aria-label={trans('Traffic for :name', { name: row.name })}
                                >
                                    <FilledIcon name="chevron-right" size={14} />
                                </Link>
                            ) : null}
                        </SettingsRow>
                    ))}
                    <p className="py-2.5 text-[12px]/4 text-fg-muted">
                        {trans(
                            'The last 24 hours. Errors are the share of server errors (5xx). A site that writes no access log has no numbers; its page says how to start one.',
                        )}
                    </p>
                </>
            ) : null}
        </DashTray>
    );
}
