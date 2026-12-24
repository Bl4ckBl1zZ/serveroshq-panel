/** resources/js/components/machines/UpdatesDialog.vue */
import { LoaderCircle } from 'lucide-react';
import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import StaleServicesNote, { type Restarts } from '@/ui/components/machines/StaleServicesNote';
import UpdateRestartsNote from '@/ui/components/machines/UpdateRestartsNote';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import AppButton from '@/ui/components/workspace/AppButton';
import TickBox from '@/ui/components/workspace/TickBox';
import { suspectLostReply, watchForRestart } from '@/ui/composables/usePanelRestart';
import { RequestError, errorMessage, failIfBad, jobReason, responseError } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { SolarPower as Power } from '@/ui/lib/solarIcons';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { allPicked, toggle, uniqueUpdates } from '@/ui/lib/updatePicks';
import { heldBack, listUnits, mayRestart, restartsKnown, type HeldBack, type UpdateService } from '@/ui/lib/updateRestarts';
import { cn } from '@/ui/lib/utils';
import type { RouteDefinition } from '@/ui/lib/wayfinder';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';
import updatesRoutes from '@/ui/routes/workspace/machines/updates';

type Package = {
    name: string;
    from: string | null;
    to: string | null;
    security: boolean;
    archs?: string[];
    services?: UpdateService[] | null;
};
type Report = {
    manager: string | null;
    packages: Package[];
    rebootRequired: boolean;
    restarts?: Restarts | null;
    applied: boolean;
    held?: string[];
};
type Snapshot = {
    checkedAt: string | null;
    complete: boolean;
    rebootRequired: boolean;
    restarts: Restarts | null;
    held: string[];
    packages: Package[];
    canPick: boolean;
    protected?: string[];
};
type JobStatus = {
    state: string;
    canPick: boolean;
    phase: string | null;
    log: string[];
    error: { message?: string; next_step?: string } | null;
    report: Report | null;
    restarts: {
        failed: { unit: string; message: string | null }[];
        after: Restarts | null;
    } | null;
};

type Step = 'checking' | 'ready' | 'installing' | 'done' | 'failed' | 'rebooting';

/** A piece of state the async steps can read after an await (Vue's ref.value). */
function useLive<T>(initial: T): [T, (value: T) => void, { current: T }] {
    const [value, setValue] = useState(initial);
    const live = useRef(initial);
    const set = useCallback((next: T) => {
        live.current = next;
        setValue(next);
    }, []);

    return [value, set, live];
}

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

export default function UpdatesDialog({
    machineId,
    machineName,
    open,
    onOpenChange,
}: {
    machineId: number;
    machineName: string;
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const page = usePage<{ workspace: { slug: string } }>();
    const slug = page.props.workspace.slug;

    const [step, setStep, stepLive] = useLive<Step>('checking');
    const [report, setReport] = useState<Report | null>(null);
    const [log, setLog] = useState<string[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [installedSecurityOnly, setInstalledSecurityOnly] = useState(false);
    const [doing, setDoing] = useState<'install' | 'restart'>('install');
    const [refreshing, setRefreshing, refreshingLive] = useLive(false);
    const [checkedAt, setCheckedAt] = useState<string | null>(null);
    const [held, setHeld, heldLive] = useLive<string[]>([]);
    const [refreshError, setRefreshError] = useState<string | null>(null);
    const [protectedUnits, setProtectedUnits] = useState<string[]>([]);
    const [when, setWhen] = useState<'now' | 'later'>('now');
    const [at, setAt] = useState('');
    // The earliest time the picker offers, five minutes from when "Install at" was picked.
    const [minAt, setMinAt] = useState('');
    const [sending, setSending, sendingLive] = useLive(false);
    const [formError, setFormError] = useState<string | null>(null);
    // Updates that may restart a protected service, waiting for a yes by name.
    const [heldConfirm, setHeldConfirm] = useState<HeldBack[] | null>(null);
    const logBox = useRef<HTMLPreElement>(null);
    const pollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const jobTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const active = useRef(false);
    const mounted = useRef(true);

    // One row per package name: the name is what installs, so it's the key.
    const sorted = uniqueUpdates(report?.packages ?? []);
    const security = sorted.filter((p) => p.security);
    const total = sorted.length;

    const [selected, setSelected] = useState<string[]>([]);
    const [canPick, setCanPick] = useState(false);
    const allSelected = allPicked(selected, sorted);
    const picked = canPick ? sorted.filter((p) => selected.includes(p.name)) : sorted;
    const pickedKnown = restartsKnown(picked);
    const pickedRestarts = mayRestart(picked);
    const pickedHeld = heldBack(picked, protectedUnits);
    const and = trans('and');
    const heldUnits = [...new Set((heldConfirm ?? []).flatMap((h) => h.units))];

    function machineArgs() {
        return { workspace: slug, machine: machineId };
    }

    function pick(name: string, on: boolean): void {
        setSelected((current) => toggle(current, name, on));
    }

    function pickAll(on: boolean, packages: Package[] = report?.packages ?? []): void {
        setSelected(on ? uniqueUpdates(packages).map((p) => p.name) : []);
    }

    function pickSecurity(): void {
        setSelected(security.map((p) => p.name));
    }

    async function post(route: RouteDefinition, body: object = {}): Promise<string | null> {
        const response = await fetch(onWorkspace(route).url, {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
                'X-CSRF-TOKEN': csrf(),
            },
            body: JSON.stringify(body),
        });
        await failIfBad(response);
        const json = await response.json().catch(() => ({}));
        return json.jobId ?? null;
    }

    /**
     * Polls the job until it ends. A check stops when the dialog closes; an
     * install or restart (`untilDone`) keeps going while the dialog is closed,
     * so it still ends on done or failed when the dialog opens again.
     */
    function follow(jobId: string, onUpdate?: (s: JobStatus) => void, untilDone = false): Promise<JobStatus> {
        const timer = untilDone ? jobTimer : pollTimer;

        return new Promise((resolve, reject) => {
            const tick = async () => {
                if (!(untilDone ? mounted.current : active.current)) return;
                try {
                    const response = await fetch(
                        onWorkspace(
                            updatesRoutes.show({
                                ...machineArgs(),
                                job: jobId,
                            }),
                        ).url,
                        {
                            credentials: 'same-origin',
                            headers: { Accept: 'application/json' },
                            cache: 'no-store',
                        },
                    );
                    // A 4xx (job gone, signed out, no access) won't change by asking again.
                    if (!response.ok && response.status < 500) {
                        reject(new Error(await responseError(response)));
                        return;
                    }
                    const status = (await response.json()) as JobStatus;
                    if (typeof status?.state === 'string') {
                        onUpdate?.(status);
                        if (!['queued', 'running'].includes(status.state)) {
                            resolve(status);
                            return;
                        }
                    }
                } catch {}
                timer.current = setTimeout(tick, 1500);
            };
            void tick();
        });
    }

    function failure(status: JobStatus): string {
        if (status.state === 'stale') return trans('The machine stopped answering. Check it’s online and try again.');
        return jobReason(status.error, trans('That didn’t finish. Try again.'));
    }

    async function snapshot(): Promise<Snapshot | null> {
        try {
            const response = await fetch(onWorkspace(updatesRoutes.snapshot(machineArgs())).url, {
                credentials: 'same-origin',
                headers: { Accept: 'application/json' },
                cache: 'no-store',
            });
            return response.ok ? ((await response.json()) as Snapshot) : null;
        } catch {
            return null;
        }
    }

    async function check(): Promise<void> {
        setError(null);
        setFormError(null);
        setHeldConfirm(null);
        setRefreshError(null);
        const kept = await snapshot();
        if (!active.current) return;
        if (kept?.checkedAt) {
            setReport({
                manager: null,
                packages: kept.packages,
                rebootRequired: kept.rebootRequired,
                restarts: kept.restarts,
                applied: false,
            });
            pickAll(true, kept.packages);
            setCanPick(kept.canPick);
            setCheckedAt(kept.checkedAt);
            setHeld(kept.held);
            setProtectedUnits(kept.protected ?? []);
            setRefreshing(true);
            setStep('ready');
        } else {
            setReport(null);
            setStep('checking');
        }
        try {
            const jobId = await post(updatesRoutes.check(machineArgs()));
            if (!jobId) throw new Error('Couldn’t start the check.');
            const status = await follow(jobId);
            if (status.state !== 'succeeded' || !status.report) {
                throw new Error(failure(status));
            }
            if (!active.current || (stepLive.current !== 'ready' && stepLive.current !== 'checking')) {
                return;
            }
            setReport(status.report);
            pickAll(true, status.report.packages);
            setCanPick(status.canPick);
            setCheckedAt(new Date().toISOString());
            setHeld(status.report.held ?? heldLive.current);
            setStep('ready');
        } catch (cause) {
            if (!active.current) return;
            if (refreshingLive.current && stepLive.current === 'ready') {
                setRefreshError(errorMessage(cause));
            } else {
                setError(errorMessage(cause));
                setStep('failed');
            }
        } finally {
            setRefreshing(false);
        }
    }

    function pickLater(): void {
        const d = new Date(Date.now() + 5 * 60_000);
        d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
        setMinAt(d.toISOString().slice(0, 16));
        setWhen('later');
    }

    async function requestInstall(body: object): Promise<{ jobId?: string; heldBack?: HeldBack[] }> {
        const response = await fetch(onWorkspace(updatesRoutes.install(machineArgs())).url, {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
                'X-CSRF-TOKEN': csrf(),
            },
            body: JSON.stringify(body),
        });
        if (response.status === 409) {
            const json = await response
                .clone()
                .json()
                .catch(() => ({}));
            if (Array.isArray(json.heldBack)) return { heldBack: json.heldBack as HeldBack[] };
        }
        await failIfBad(response);
        return (await response.json().catch(() => ({}))) as { jobId?: string };
    }

    async function install(confirmProtected = false): Promise<void> {
        const packages = allSelected ? null : [...selected];
        const onlySecurity =
            packages !== null && security.length > 0 && packages.length === security.length && security.every((p) => packages.includes(p.name));
        const later = when === 'later';
        if (sendingLive.current || (later && !at)) return;
        setSending(true);
        setFormError(null);
        try {
            const sent = await requestInstall({
                ...(packages ? { security_only: onlySecurity, packages } : { security_only: false }),
                ...(later ? { at: new Date(at).toISOString() } : {}),
                ...(confirmProtected ? { confirm_protected: true } : {}),
            });
            if (sent.heldBack) {
                setHeldConfirm(sent.heldBack);
                return;
            }
            setHeldConfirm(null);
            if (later) {
                toast.success(
                    trans('Updates planned for :when on :machineName.', {
                        when: new Date(at).toLocaleString(),
                        machineName: String(machineName),
                    }),
                );
                onOpenChange(false);
                router.reload({ only: ['overview'] });
                return;
            }
            if (!sent.jobId) throw new Error('Couldn’t start the install.');
            setStep('installing');
            setDoing('install');
            setInstalledSecurityOnly(onlySecurity);
            setError(null);
            setLog([]);
            const status = await follow(sent.jobId, (s) => setLog(s.log), true);
            if (status.state !== 'succeeded') throw new Error(failure(status));
            setReport(status.report);
            setStep('done');
            toast.success(
                trans('Updates installed on :machineName.', {
                    machineName: String(machineName),
                }),
            );
        } catch (cause) {
            if (!mounted.current) return;
            if (stepLive.current === 'ready') {
                setFormError(errorMessage(cause));
            } else {
                if (!active.current) toast.error(errorMessage(cause));
                setError(errorMessage(cause));
                setStep('failed');
            }
        } finally {
            setSending(false);
        }
    }

    async function restartServices(): Promise<void> {
        const before = report;
        setStep('installing');
        setDoing('restart');
        setError(null);
        setLog([]);
        try {
            const jobId = await post(updatesRoutes.restart(machineArgs()));
            if (!jobId) throw new Error('Couldn’t start the restart.');
            const status = await follow(jobId, (s) => setLog(s.log), true);
            const after = status.restarts?.after ?? null;
            const failed = status.restarts?.failed ?? [];
            if (status.state !== 'succeeded') {
                // A restart that failed part way still says what's left and what didn't come back.
                if (before && after) {
                    setReport({ ...before, restarts: after, rebootRequired: after.reboot.length > 0 });
                }
                throw new Error(
                    failed.length
                        ? `${failure(status)} ${trans('These didn’t come back up: :units', { units: failed.map((f) => f.unit).join(', ') })}`
                        : failure(status),
                );
            }
            if (before) {
                setReport({ ...before, restarts: after, rebootRequired: after ? after.reboot.length > 0 : before.rebootRequired });
            }
            setStep('done');
            if (failed.length) {
                toast.error(trans('These didn’t come back up: :units', { units: failed.map((f) => f.unit).join(', ') }));
            } else {
                toast.success(
                    trans('Services restarted on :machineName.', {
                        machineName: String(machineName),
                    }),
                );
            }
        } catch (cause) {
            if (!mounted.current) return;
            if (!active.current) toast.error((cause as Error).message);
            setError((cause as Error).message);
            setStep('failed');
        }
    }

    async function reboot(): Promise<void> {
        try {
            await post(machinesRoutes.reboot(machineArgs()));
            watchForRestart();
            setStep('rebooting');
            toast.success(
                trans('Restarting :machineName. Alerts are held for 10 minutes.', {
                    machineName: String(machineName),
                }),
            );
        } catch (cause) {
            // The machine may host the panel and have gone down before the reply got out.
            suspectLostReply(cause instanceof RequestError ? cause.status : null);
            toast.error(errorMessage(cause));
        }
    }

    useEffect(() => {
        if (logBox.current) logBox.current.scrollTop = logBox.current.scrollHeight;
    }, [log.length]);

    const onOpen = useEffectEvent(() => {
        if (stepLive.current !== 'installing') {
            void check();
        }
    });

    // Vue: watch(open, ..., { immediate: true }). The check starts a tick later,
    // so it runs once under StrictMode's double effects.
    useEffect(() => {
        active.current = open;
        clearTimeout(pollTimer.current);
        if (!open) return;
        const start = setTimeout(onOpen);
        return () => clearTimeout(start);
    }, [open]);

    useEffect(() => {
        mounted.current = true;

        return () => {
            mounted.current = false;
            active.current = false;
            clearTimeout(pollTimer.current);
            clearTimeout(jobTimer.current);
        };
    }, []);

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>{trans('System updates')}</DialogTitle>
                    <DialogDescription>
                        {' ' +
                            trans(
                                'Operating system packages waiting on :machineName, installed with :value. Your apps and databases in Docker aren’t touched.',
                                {
                                    machineName,
                                    value: report?.manager ?? trans('its package manager'),
                                },
                            ) +
                            ' '}
                    </DialogDescription>
                </DialogHeader>

                {step === 'checking' ? (
                    <p className="flex items-center gap-2 py-6 text-[13px]/5 text-(--ds-text-muted)" role="status">
                        <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" strokeWidth={2} />
                        {trans('Checking for updates. This can take a minute.') + ' '}
                    </p>
                ) : step === 'ready' && report ? (
                    <>
                        <p className="flex items-center gap-2 text-[13px]/5">
                            <span
                                className={cn('size-2 rounded-full', security.length ? 'bg-(--ds-amber)' : total ? 'bg-(--ds-blue)' : 'bg-(--ds-green)')}
                                aria-hidden="true"
                            />
                            <span className="font-medium">
                                {total === 0
                                    ? trans('Everything is up to date')
                                    : trans(total === 1 ? ':total update waiting' : ':total updates waiting', { total: String(total) })}
                            </span>
                            {security.length ? (
                                <span className="text-(--ds-text-muted)">
                                    {trans('· :length for security', {
                                        length: String(security.length ?? ''),
                                    })}
                                </span>
                            ) : null}
                        </p>

                        <p className="-mt-2 flex items-center gap-2 text-[12.5px]/4.5 text-(--ds-text-muted)" role="status">
                            {refreshing ? (
                                <>
                                    <LoaderCircle className="size-3 animate-spin motion-reduce:animate-none" strokeWidth={2} />
                                    {trans('From the check :when. Checking again for anything newer…', { when: timeAgo(checkedAt) })}
                                </>
                            ) : refreshError ? (
                                <span className="text-(--ds-amber)">
                                    {trans('From the check :when. Checking again didn’t work: :error', {
                                        when: timeAgo(checkedAt),
                                        error: refreshError,
                                    })}
                                </span>
                            ) : null}
                        </p>

                        {canPick && total > 1 ? (
                            <div className="-mb-1 flex items-center gap-3 text-[13px]/5">
                                <label className="flex cursor-pointer items-center gap-2 text-(--ds-text-secondary) select-none">
                                    <TickBox value={allSelected} onValueChange={(on) => pickAll(on)} />
                                    {trans('Select all') + ' '}
                                </label>
                                {security.length && security.length < total ? (
                                    <button
                                        type="button"
                                        className="cursor-pointer rounded-sm font-medium text-(--ds-text-muted) hover:text-(--ds-text) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)"
                                        onClick={pickSecurity}
                                    >
                                        {' ' + trans('Security only') + ' '}
                                    </button>
                                ) : null}
                            </div>
                        ) : null}

                        {total ? (
                            <ul
                                className="max-h-64 divide-y divide-(--ds-divider) overflow-y-auto rounded-[10px] border border-(--ds-border)"
                                aria-label={trans('Waiting updates')}
                            >
                                {sorted.map((pkg) => (
                                    <li key={pkg.name}>
                                        <label
                                            className={cn(
                                                'grid items-center gap-3 px-3.5 py-2 text-[13px]/5',
                                                canPick ? 'cursor-pointer grid-cols-[auto_minmax(0,1fr)_auto] hover:bg-(--ds-row-hover)' : 'grid-cols-[minmax(0,1fr)_auto]',
                                            )}
                                        >
                                            {canPick ? <TickBox
                                                    value={selected.includes(pkg.name)}
                                                    aria-label={trans('Install :name', {
                                                        name: String(pkg.name),
                                                    })}
                                                    onValueChange={(on: boolean) => pick(pkg.name, on)}
                                                /> : null}
                                            <span className="flex min-w-0 items-center gap-2">
                                                <span className="truncate font-ui-mono text-xs/5">{pkg.name}</span>
                                                {(pkg.archs?.length ?? 0) > 1 ? (
                                                    <span className="hidden shrink-0 font-ui-mono text-[11px]/5 text-(--ds-text-faint) sm:inline">{pkg.archs!.join(', ')}</span>
                                                ) : null}
                                                {pkg.security ? (
                                                    <span className="shrink-0 rounded-[4px] bg-(--ds-amber)/12 px-1.5 text-[11px]/4.5 font-medium text-(--ds-amber)">
                                                        {trans('Security')}
                                                    </span>
                                                ) : null}
                                            </span>
                                            <span className="truncate font-ui-mono text-[11px]/5 text-(--ds-text-faint)" title={`${pkg.from ?? ''} → ${pkg.to ?? ''}`}>
                                                {pkg.to}
                                            </span>
                                        </label>
                                    </li>
                                ))}
                            </ul>
                        ) : null}

                        {held.length ? (
                            <p className="text-[13px]/5 text-(--ds-text-muted)">
                                {trans('Held at their version, so updates leave them be: :names', {
                                    names: held.join(', '),
                                })}
                            </p>
                        ) : null}
                        {report.restarts ? (
                            <StaleServicesNote restarts={report.restarts} busy={refreshing} onRestart={() => void restartServices()} />
                        ) : report.rebootRequired ? (
                            <p className="text-[13px]/5 text-(--ds-amber)">{' ' + trans('An earlier update is waiting for a restart to finish.') + ' '}</p>
                        ) : null}
                        {total && pickedKnown ? (
                            <>
                                <UpdateRestartsNote restarts={pickedRestarts} />
                                {!pickedRestarts.some((r) => r.running) ? (
                                    <p className="text-[13px]/5 text-(--ds-text-muted)">{trans('Nothing running here belongs to these updates.')}</p>
                                ) : null}
                            </>
                        ) : null}
                        {(heldConfirm ? [] : pickedHeld).map((h) => (
                            <p key={h.name} className="text-[13px]/5 text-(--ds-amber)">
                                {when === 'later'
                                    ? trans('Held back: :name, because it may restart :units', {
                                          name: h.name,
                                          units: listUnits(h.units, and),
                                      })
                                    : trans(':name may restart :units, which this machine protects. You’ll be asked to confirm.', {
                                          name: h.name,
                                          units: listUnits(h.units, and),
                                      })}
                            </p>
                        ))}
                        {!canPick && total > 1 ? (
                            <p className="text-[13px]/5 text-(--ds-text-muted)">
                                {' ' + trans('To pick which updates to install, update this machine’s daemon first:')}{' '}
                                <code className="font-ui-mono text-xs text-(--ds-text)">sudo serverosd update</code>
                            </p>
                        ) : null}

                        {heldConfirm ? (
                            <div className="flex flex-col gap-2 rounded-[10px] border border-(--ds-amber)/40 px-3.5 py-3 text-[13px]/5" role="alert">
                                <p className="font-medium">{trans('This may restart :units, which this machine protects.', { units: listUnits(heldUnits, and) })}</p>
                                <p className="text-(--ds-text-muted)">{trans('Install anyway, or go back and leave those updates out.')}</p>
                                <div className="flex flex-wrap justify-end gap-2">
                                    <AppButton size="sm" onClick={() => setHeldConfirm(null)}>
                                        {trans('Back')}
                                    </AppButton>
                                    <AppButton size="sm" variant="primary" disabled={sending} onClick={() => void install(true)}>
                                        {trans('Restart :units and install', { units: listUnits(heldUnits, and) })}
                                    </AppButton>
                                </div>
                            </div>
                        ) : null}

                        {total && !heldConfirm ? (
                            <div className="flex flex-wrap items-center gap-3 text-[13px]/5">
                                <div className="ds-segments" role="group">
                                    <button type="button" className="cursor-pointer" aria-pressed={when === 'now'} onClick={() => setWhen('now')}>
                                        {trans('Install now')}
                                    </button>
                                    <button type="button" className="cursor-pointer" aria-pressed={when === 'later'} onClick={pickLater}>
                                        {trans('Install at…')}
                                    </button>
                                </div>
                                {when === 'later' ? (
                                    <input
                                        value={at}
                                        onChange={(event) => setAt(event.target.value)}
                                        type="datetime-local"
                                        min={minAt}
                                        aria-label={trans('Install at')}
                                        className="h-8 rounded-[8px] border border-(--ds-border) bg-(--ds-field) px-2 text-[13px] tabular-nums outline-none focus-visible:border-(--ds-border-hover)"
                                    />
                                ) : null}
                            </div>
                        ) : null}
                        {formError ? <p className="text-[13px]/5 text-(--ds-red)">{formError}</p> : null}

                        {!heldConfirm ? (
                        <div className="flex flex-wrap items-center justify-end gap-2">
                            {report.rebootRequired ? (
                                <AppButton size="sm" onClick={() => void reboot()}>
                                    <Power className="size-3.5 opacity-60" strokeWidth={1.75} />
                                    {trans('Restart machine') + ' '}
                                </AppButton>
                            ) : null}
                            {total ? (
                                <AppButton
                                    size="sm"
                                    variant="primary"
                                    disabled={selected.length === 0 || refreshing || sending || (when === 'later' && !at)}
                                    onClick={() => void install()}
                                >
                                    {selected.length === 0
                                        ? trans('Pick updates to install')
                                        : when === 'later'
                                          ? trans('Plan the install')
                                          : allSelected
                                            ? total === 1
                                                ? trans('Install update')
                                                : trans('Install all :total', {
                                                      total: String(total),
                                                  })
                                            : trans('Install :selectedCount of :total', {
                                                  selectedCount: String(selected.length),
                                                  total: String(total),
                                              })}
                                </AppButton>
                            ) : (
                                <AppButton size="sm" onClick={() => onOpenChange(false)}>
                                    {' ' + trans('Done') + ' '}
                                </AppButton>
                            )}
                        </div>
                        ) : null}
                    </>
                ) : step === 'installing' || step === 'done' ? (
                    <>
                        <p className="flex items-center gap-2 text-[13px]/5" role="status">
                            {step === 'installing' ? (
                                <LoaderCircle className="size-3.5 animate-spin text-(--ds-text-muted) motion-reduce:animate-none" strokeWidth={2} />
                            ) : (
                                <span className="size-2 rounded-full bg-(--ds-green)" aria-hidden="true" />
                            )}
                            <span className="font-medium">
                                {doing === 'restart'
                                    ? step === 'installing'
                                        ? trans('Restarting services…')
                                        : trans('Services restarted')
                                    : step === 'installing'
                                      ? installedSecurityOnly
                                          ? trans('Installing security updates…')
                                          : trans('Installing updates…')
                                      : trans('Updates installed')}
                            </span>
                            {step === 'installing' ? <span className="text-(--ds-text-muted)">{trans('You can close this; it keeps going.')}</span> : null}
                        </p>
                        <pre
                            ref={logBox}
                            className="max-h-64 min-h-24 overflow-auto rounded-[10px] bg-(--ds-code) px-3.5 py-3 font-ui-mono text-[11px]/4.5 whitespace-pre-wrap text-(--ds-text-secondary)"
                        >
                            {log.join('\n') || trans('Starting…')}
                        </pre>
                        {step === 'done' && report?.restarts ? (
                            <StaleServicesNote restarts={report.restarts} onRestart={() => void restartServices()} />
                        ) : step === 'done' && report?.rebootRequired ? (
                            <p className="text-[13px]/5 text-(--ds-amber)">
                                {' ' +
                                    trans(
                                        'Some updates finish after a restart, usually the kernel. Restarting takes your services offline for a minute or two.',
                                    ) +
                                    ' '}
                            </p>
                        ) : null}
                        {step === 'done' ? (
                            <div className="flex items-center justify-end gap-2">
                                {report?.rebootRequired ? (
                                    <AppButton size="sm" variant="primary" onClick={() => void reboot()}>
                                        <Power className="size-3.5 opacity-70" strokeWidth={1.75} />
                                        {trans('Restart now') + ' '}
                                    </AppButton>
                                ) : null}
                                <AppButton size="sm" onClick={() => onOpenChange(false)}>
                                    {report?.rebootRequired ? trans('Later') : trans('Done')}
                                </AppButton>
                            </div>
                        ) : null}
                    </>
                ) : step === 'rebooting' ? (
                    <p className="py-4 text-[13px]/5 text-(--ds-text-secondary)">
                        {trans(':machineName is restarting. It shows as online again in a minute or two. Alerts about it are held for 10 minutes.', { machineName }) + ' '}
                    </p>
                ) : step === 'failed' ? (
                    <>
                        <p className="text-[13px]/5 text-(--ds-red)">{error}</p>
                        {log.length ? (
                            <pre className="max-h-48 overflow-auto rounded-[10px] bg-(--ds-code) px-3.5 py-3 font-ui-mono text-[11px]/4.5 whitespace-pre-wrap text-(--ds-text-secondary)">
                                {log.slice(-40).join('\n')}
                            </pre>
                        ) : null}
                        <div className="flex justify-end">
                            <AppButton size="sm" onClick={() => void check()}>
                                {trans('Check again')}
                            </AppButton>
                        </div>
                    </>
                ) : null}
            </DialogContent>
        </Dialog>
    );
}
