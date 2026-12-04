/** resources/js/components/updates/ContainerUpdates.vue */
import { ChevronDown, ChevronRight, CircleArrowUp, CircleCheck, CircleHelp, Hammer, LoaderCircle } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import FilterPills from '@/ui/components/dash/FilterPills';
import SearchWell from '@/ui/components/dash/SearchWell';
import TintBadge from '@/ui/components/summary/TintBadge';
import { errorMessage } from '@/ui/lib/errors';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import containerImagesRoutes from '@/ui/routes/workspace/container-images';
import { sendJson, severityDot, shortAgo } from './updates';
import type { Severity } from './updates';

export type ContainerRow = {
    id: number;
    machineId: number;
    machine: string | null;
    container: string;
    service: string;
    image: string;
    state: 'available' | 'current' | 'local' | 'unknown';
    error: string | null;
    checkedAt: string | null;
    availableSince: string | null;
    scannedAt: string | null;
    updateJob: string | null;
    vulnerabilities: {
        total: number;
        critical: number;
        high: number;
        exploited: number;
    };
};

type Finding = {
    cve: string;
    title: string | null;
    severity: Severity;
    severityLabel: string;
    exploited: boolean;
    url: string;
    package: string;
    installed: string | null;
    fixedIn: string | null;
};

const needsAttention = (row: ContainerRow) => row.state === 'available' || row.vulnerabilities.total > 0;

function vulnLine(row: ContainerRow): string {
    const v = row.vulnerabilities;
    if (!v.total) return row.scannedAt ? trans('None known') : '–';
    const worst = [v.critical ? trans(':count critical', { count: String(v.critical) }) : '', v.high ? trans(':count high', { count: String(v.high) }) : ''].filter(Boolean);

    return worst.length ? `${v.total} (${worst.join(', ')})` : String(v.total);
}

export default function ContainerUpdates({ containers, canManage }: { containers: ContainerRow[]; canManage: boolean }) {
    const page = usePage<{ workspace: { slug: string } }>();
    const slug = page.props.workspace.slug;
    // "Checked 5 min ago" reads the clock: only in the browser.
    const mounted = useMounted();

    const [filter, setFilter] = useState<'attention' | 'all'>('attention');
    const [search, setSearch] = useState('');
    const [pickedIds, setPicked] = useState<number[]>([]);
    const [updating, setUpdating] = useState(false);
    const [checking, setChecking] = useState(false);
    const [open, setOpen] = useState<number | null>(null);
    const [findings, setFindings] = useState<Record<number, Finding[]>>({});
    const [loadingFindings, setLoadingFindings] = useState<number | null>(null);

    const q = search.trim().toLowerCase();
    const shown = (filter === 'attention' ? containers.filter(needsAttention) : containers).filter(
        (row) => !q || `${row.container} ${row.image} ${row.machine ?? ''}`.toLowerCase().includes(q),
    );
    const updatable = shown.filter((row) => row.state === 'available' && !row.updateJob);
    // Picks that can no longer update drop out, as the watch on containers did.
    const picked = pickedIds.filter((id) => updatable.some((row) => row.id === id));
    const allPicked = updatable.length > 0 && updatable.every((row) => picked.includes(row.id));
    const running = containers.some((row) => row.updateJob);
    const lastCheck =
        containers
            .map((row) => row.checkedAt)
            .filter((at): at is string => !!at)
            .sort()
            .at(-1) ?? null;

    // While an update runs, look again every few seconds; each reload hands
    // new containers, which runs this again.
    useEffect(() => {
        if (!running) return;
        const timer = setTimeout(() => router.reload({ only: ['containers'] }), 3000);

        return () => clearTimeout(timer);
    }, [running, containers]);

    async function update(ids: number[]): Promise<void> {
        setUpdating(true);
        try {
            const result = await sendJson<{ queued: Record<string, string>; failed: { container: string; error: string }[] }>(
                'POST',
                onWorkspace(containerImagesRoutes.update(slug)).url,
                { ids },
            );
            const count = Object.keys(result.queued).length;
            if (count) {
                toast.success(count === 1 ? trans('Updating 1 container.') : trans('Updating :count containers.', { count: String(count) }));
            }
            for (const failure of result.failed) {
                toast.error(`${failure.container}: ${failure.error}`);
            }
            setPicked([]);
            router.reload({ only: ['containers'] });
        } catch (e) {
            toast.error(errorMessage(e));
        } finally {
            setUpdating(false);
        }
    }

    async function checkNow(): Promise<void> {
        setChecking(true);
        try {
            await sendJson('POST', onWorkspace(containerImagesRoutes.check(slug)).url);
            toast.success(trans('Checking registries. New images show up in a minute.'));
            router.reload({ only: ['containers'] });
        } catch (e) {
            toast.error(errorMessage(e));
        } finally {
            setChecking(false);
        }
    }

    async function toggleFindings(row: ContainerRow): Promise<void> {
        if (open === row.id) {
            setOpen(null);

            return;
        }
        setOpen(row.id);
        if (findings[row.id]) return;
        setLoadingFindings(row.id);
        try {
            const list = (await sendJson<{ findings: Finding[] }>('GET', onWorkspace(containerImagesRoutes.vulnerabilities({ workspace: slug, image: row.id })).url))
                .findings;
            setFindings((current) => ({ ...current, [row.id]: list }));
        } catch (e) {
            toast.error(errorMessage(e));
            setOpen(null);
        } finally {
            setLoadingFindings(null);
        }
    }

    function pick(id: number, on: boolean): void {
        setPicked(on ? [...new Set([...picked, id])] : picked.filter((n) => n !== id));
    }

    return (
        <section className="flex flex-col" aria-labelledby="containers-heading">
            <h2 id="containers-heading" className="sr-only">
                {trans('Containers')}
            </h2>
            <div className="flex h-14 items-center gap-2 px-5 max-md:flex-wrap max-md:py-3 md:h-14">
                <SearchWell value={search} onValueChange={setSearch} placeholder={trans('Search containers')} width={300} className="max-sm:w-full!" />
                <FilterPills
                    value={filter}
                    onValueChange={setFilter}
                    label={trans('Show')}
                    options={[
                        { value: 'attention', label: trans('Needs attention'), count: containers.filter(needsAttention).length },
                        { value: 'all', label: trans('All'), count: containers.length },
                    ]}
                />
                <div className="flex-1" />
                {canManage ? (
                    <>
                        {picked.length ? (
                            <span className="text-[12.5px]/4 font-medium tracking-[-0.005em] text-fg-secondary">{trans(':count selected', { count: String(picked.length) })}</span>
                        ) : null}
                        {picked.length ? (
                            <DashButton
                                label={picked.length === 1 ? trans('Update 1 container') : trans('Update :count containers', { count: String(picked.length) })}
                                loading={updating}
                                onClick={() => void update(picked)}
                            />
                        ) : null}
                        <DashButton icon="update-fill" label={trans('Check registries now')} loading={checking} onClick={() => void checkNow()} />
                        <span className="h-[18px] w-[0.5px] shrink-0 bg-edge-control max-md:hidden" aria-hidden="true" />
                    </>
                ) : null}
                <span className="shrink-0 text-[12px]/4 text-fg-muted max-md:hidden">
                    {lastCheck ? (mounted ? trans('Checked :when', { when: shortAgo(lastCheck) }) : '') : trans('Not checked yet')}
                </span>
            </div>

            <DashTable
                className="border-t-[0.5px] border-edge"
                head={
                    <>
                        <DashTh
                            icon="layers-fill"
                            width={250}
                            first
                            lead={
                                canManage ? (
                                    <DashCheckbox
                                        value={allPicked}
                                        label={trans('Pick every container with a newer image')}
                                        onValueChange={() => setPicked(allPicked ? [] : updatable.map((row) => row.id))}
                                    />
                                ) : undefined
                            }
                        >
                            {trans('Container')}
                        </DashTh>
                        <DashTh icon="package-fill" width={300}>
                            {trans('Image')}
                        </DashTh>
                        <DashTh icon="update-fill" width={230}>
                            {trans('Status')}
                        </DashTh>
                        <DashTh icon="monitors-fill" width={200}>
                            {trans('Vulnerabilities')}
                        </DashTh>
                        <DashTh fill className="border-r-0!" />
                    </>
                }
            >
                {shown.map((row) => {
                    const Chevron = open === row.id ? ChevronDown : ChevronRight;

                    return (
                        <Fragment key={row.id}>
                            <DashTr>
                                <DashTd
                                    first
                                    lead={
                                        canManage ? (
                                            row.state === 'available' && !row.updateJob ? (
                                                <DashCheckbox value={picked.includes(row.id)} label={trans('Pick :name', { name: row.container })} onValueChange={(on) => pick(row.id, on)} />
                                            ) : (
                                                <span className="size-[15px] shrink-0" />
                                            )
                                        ) : undefined
                                    }
                                >
                                    <span className="truncate font-medium tracking-[-0.01em] text-fg-primary">{row.container}</span>
                                    <span className="truncate text-[12px]/4 text-fg-tertiary">{row.machine}</span>
                                </DashTd>
                                <DashTd>
                                    <span className="truncate font-ui-mono text-[12px]/4 text-fg-secondary" title={row.image}>
                                        {row.image}
                                    </span>
                                </DashTd>
                                <DashTd>
                                    {row.updateJob ? (
                                        <TintBadge tone="blue" icon={LoaderCircle} spin label={trans('Updating')} />
                                    ) : row.state === 'available' ? (
                                        <>
                                            <TintBadge tone="blue" icon={CircleArrowUp} label={trans('Newer image')} />
                                            {row.availableSince && mounted ? <span className="text-[12px]/4 text-fg-tertiary">{shortAgo(row.availableSince)}</span> : null}
                                        </>
                                    ) : row.state === 'current' ? (
                                        <TintBadge tone="green" icon={CircleCheck} label={trans('Up to date')} />
                                    ) : row.state === 'local' ? (
                                        <TintBadge tone="grey" icon={Hammer} label={trans('Built on the machine')} />
                                    ) : (
                                        <span className="flex min-w-0 items-center gap-2" title={row.error ?? undefined}>
                                            <TintBadge tone="amber" icon={CircleHelp} label={trans('Couldn’t check')} />
                                        </span>
                                    )}
                                </DashTd>
                                <DashTd>
                                    {row.vulnerabilities.total ? (
                                        <button
                                            type="button"
                                            className="flex cursor-pointer items-center gap-2 rounded-[4px] focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                            aria-expanded={open === row.id}
                                            onClick={() => void toggleFindings(row)}
                                        >
                                            <span
                                                className="size-1.5 shrink-0 rounded-full"
                                                style={{ backgroundColor: severityDot[row.vulnerabilities.critical ? 'critical' : row.vulnerabilities.high ? 'high' : 'medium'] }}
                                                aria-hidden="true"
                                            />
                                            <span className="font-medium text-fg-primary">{vulnLine(row)}</span>
                                            {row.vulnerabilities.exploited ? (
                                                <span className="flex h-[18px] items-center rounded-[4px] bg-[color-mix(in_srgb,var(--dash-down)_14%,transparent)] px-[5px] text-[11px]/[14px] font-medium text-status-down">
                                                    {trans('Exploited')}
                                                </span>
                                            ) : null}
                                            <Chevron className="size-3.5 text-fg-muted" strokeWidth={2} aria-hidden="true" />
                                        </button>
                                    ) : (
                                        <span className="text-fg-faint">{vulnLine(row)}</span>
                                    )}
                                </DashTd>
                                <DashTd className="border-r-0! [&>div]:justify-end">
                                    {row.state === 'unknown' && row.error ? (
                                        <span className="max-w-80 truncate text-[12px]/4 text-fg-muted" title={row.error}>
                                            {row.error}
                                        </span>
                                    ) : null}
                                    {canManage && row.state === 'available' && !row.updateJob ? (
                                        <DashButton size="sm" label={trans('Update')} disabled={updating} onClick={() => void update([row.id])} />
                                    ) : null}
                                </DashTd>
                            </DashTr>
                            {open === row.id ? (
                                <tr className="bg-surface-card-footer">
                                    <td colSpan={5} className="border-b-[0.5px] border-edge px-5 py-3 pl-[47px]">
                                        {loadingFindings === row.id ? (
                                            <p className="text-[12.5px] text-fg-muted">{trans('Loading')}</p>
                                        ) : (
                                            <>
                                                <p className="mb-2 text-[12px]/4 text-pretty text-fg-muted">
                                                    {row.state === 'available'
                                                        ? trans('These are fixed in the packages of :image’s distribution. The newer image may already have them.', { image: row.image })
                                                        : trans('These are fixed in the packages of :image’s distribution, but the image hasn’t been rebuilt with them yet.', {
                                                              image: row.image,
                                                          })}
                                                </p>
                                                <ul className="flex flex-col gap-1.5">
                                                    {(findings[row.id] ?? []).map((finding) => (
                                                        <li key={finding.cve + finding.package} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12.5px]/5">
                                                            <span
                                                                className="size-1.5 shrink-0 rounded-full"
                                                                style={{ backgroundColor: severityDot[finding.severity] ?? severityDot.unknown }}
                                                                aria-hidden="true"
                                                            />
                                                            <a
                                                                href={finding.url}
                                                                target="_blank"
                                                                rel="noopener"
                                                                className="rounded-sm font-ui-mono text-[12px] text-fg-primary underline decoration-fg-faint underline-offset-2 hover:decoration-current"
                                                            >
                                                                {finding.cve}
                                                            </a>
                                                            <span className={finding.exploited || finding.severity === 'critical' ? 'text-status-down' : 'text-fg-tertiary'}>
                                                                {finding.exploited ? trans(':severity, being exploited', { severity: finding.severityLabel }) : finding.severityLabel}
                                                            </span>
                                                            <span className="font-ui-mono text-[12px] text-fg-muted">
                                                                {finding.package} {finding.installed} → {finding.fixedIn}
                                                            </span>
                                                            {finding.title ? <span className="min-w-0 truncate text-fg-tertiary">{finding.title}</span> : null}
                                                        </li>
                                                    ))}
                                                </ul>
                                            </>
                                        )}
                                    </td>
                                </tr>
                            ) : null}
                        </Fragment>
                    );
                })}
                {!shown.length ? (
                    <tr>
                        <td colSpan={5} className="border-b-[0.5px] border-edge px-5 py-10 text-center text-[13px]/5 text-fg-muted">
                            {search
                                ? trans('No containers match your search.')
                                : containers.length
                                  ? trans('Every container runs the newest image, with no known vulnerabilities.')
                                  : trans('No containers checked yet. Machines need ServerOS daemon 0.1.1-pre.49 or newer.')}
                        </td>
                    </tr>
                ) : null}
            </DashTable>

            <p className="max-w-3xl px-5 py-4 text-[12px]/4 text-pretty text-fg-muted">
                {trans(
                    'Each container’s registry is checked about once an hour for a newer image on the same tag. Updating pulls it and starts the container again with the same settings. If it doesn’t stay up, the old one is put back.',
                )}
            </p>
        </section>
    );
}
