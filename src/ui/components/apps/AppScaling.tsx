/** resources/js/components/apps/AppScaling.vue */
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { fieldErrors, sendJson } from '@/ui/components/apps/appTypes';
import DashButton from '@/ui/components/dash/DashButton';
import DashTable from '@/ui/components/dash/DashTable';
import DashTd from '@/ui/components/dash/DashTd';
import DashTh from '@/ui/components/dash/DashTh';
import DashTr from '@/ui/components/dash/DashTr';
import DashTray from '@/ui/components/dash/DashTray';
import FilterPills from '@/ui/components/dash/FilterPills';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import type { DashStatus } from '@/ui/components/dash/StatusBadge';
import SettingsRow from '@/ui/components/machines/settings/SettingsRow';
import { describe, errorMessage } from '@/ui/lib/errors';
import { useMediaQuery } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import scalingRoutes from '@/ui/routes/workspace/apps/scaling';

type Mode = 'off' | 'manual' | 'auto';

type ScalingEvent = {
    id: number;
    action: 'up' | 'down' | 'manual' | 'hold' | 'refused';
    from: number;
    to: number;
    reason: string;
    cpu: number | null;
    repeats: number;
    jobId: string | null;
    jobState: string | null;
    jobError: string | null;
    by: string | null;
    at: string | null;
    lastAt: string | null;
};

type Scaling = {
    setting: {
        mode: Mode;
        replicas: number;
        min: number;
        max: number;
        cpuTarget: number;
        nodes: number[];
    };
    running: number;
    seen: number;
    unavailable: string | null;
    pending: { id: string; replicas: number | null; state: string } | null;
    fits: number | null;
    perCopyMb: number;
    cpu: number | null;
    max: number;
    events: ScalingEvent[];
    here: number;
    changing: boolean;
    // Sent only once copies can run on other machines.
    inProject?: boolean;
    nodes?: {
        id: number;
        name: string;
        usable: boolean;
        reason: string | null;
        copies: number;
        state: string | null;
        error: string | null;
    }[];
};

type Props = {
    service: string;
    workspaceSlug: string;
    machineId: number;
    machineName: string;
    canManage: boolean;
    online: boolean;
    onLog?: (jobId: string, title: string) => void;
};

type Form = { mode: Mode; replicas: number; min: number; max: number; cpuTarget: number; nodes: number[] };

const sameNodes = (a: number[], b: number[]) => a.length === b.length && [...a].sort().every((id, i) => id === [...b].sort()[i]);

function isDirty(state: Scaling | null, form: Form): boolean {
    const s = state?.setting;
    if (!s) return false;
    if (form.mode !== s.mode) return true;
    if (form.mode !== 'off' && state?.nodes && !sameNodes(form.nodes, s.nodes)) return true;
    if (form.mode === 'manual') return form.replicas !== s.replicas;
    if (form.mode === 'auto') return form.min !== s.min || form.max !== s.max || form.cpuTarget !== s.cpuTarget;

    return false;
}

/** v-model.number: a number when the text parses as one. */
function numberOf(value: string): number {
    const parsed = parseFloat(value);

    return Number.isNaN(parsed) ? (value as unknown as number) : parsed;
}

export default function AppScaling({ service, workspaceSlug, machineId, machineName, canManage, online, onLog }: Props) {
    const narrow = useMediaQuery('(max-width: 639px)');

    const args = {
        workspace: workspaceSlug,
        machine: machineId,
        service,
    };

    const [state, setStateValue] = useState<Scaling | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [form, setFormState] = useState<Form>({ mode: 'off', replicas: 2, min: 1, max: 4, cpuTarget: 70, nodes: [] });
    const [saving, setSaving] = useState(false);
    const [errors, setErrors] = useState<Record<string, string>>({});
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    // Gone once the tab closes, so nothing schedules another load.
    const active = useRef(true);
    // Counts saves, so a load that started before one is thrown away.
    const saves = useRef(0);
    // The latest state and form, for loads that finish later.
    const now = useRef<{ state: Scaling | null; form: Form }>({ state: null, form });

    function setState(next: Scaling | null): void {
        now.current = { ...now.current, state: next };
        setStateValue(next);
    }

    function setForm(next: Form): void {
        now.current = { ...now.current, form: next };
        setFormState(next);
    }

    function patch(change: Partial<Form>): void {
        setForm({ ...now.current.form, ...change });
    }

    function fill(next: Scaling): void {
        setState(next);
        setForm({
            mode: next.setting.mode,
            replicas: next.setting.mode === 'manual' ? next.setting.replicas : Math.max(2, next.running),
            min: next.setting.min,
            max: next.setting.max,
            cpuTarget: next.setting.cpuTarget,
            nodes: [...next.setting.nodes],
        });
    }

    const showUrl = onWorkspace(scalingRoutes.show(args)).url;

    // Every few seconds while a change is being made, every half minute
    // otherwise, for the autoscaler's decisions.
    function schedule(): void {
        clearTimeout(timer.current);
        if (!active.current) return;
        timer.current = setTimeout(() => void load(), now.current.state?.pending ? 3000 : 30000);
    }

    async function load(refill = false): Promise<void> {
        const savesBefore = saves.current;
        try {
            const answer = await sendJson(showUrl, 'GET');
            if (!answer.ok) {
                setLoadError(describe(answer.status, answer.body));

                return;
            }
            if (saves.current !== savesBefore || !active.current) return;
            setLoadError(null);
            const next = answer.body as unknown as Scaling;
            // A form nobody has touched follows what's saved.
            if (refill || !now.current.state || !isDirty(now.current.state, now.current.form)) fill(next);
            else setState(next);
        } catch (cause) {
            setLoadError(errorMessage(cause));
        } finally {
            schedule();
        }
    }

    const start = useEffectEvent(() => void load(true));

    useEffect(() => {
        active.current = true;
        const t = setTimeout(() => start(), 0);

        return () => {
            clearTimeout(t);
        };
    }, [showUrl]);

    useEffect(
        () => () => {
            active.current = false;
            clearTimeout(timer.current);
        },
        [],
    );

    const modes = [
        { value: 'off' as Mode, label: trans('Off') },
        { value: 'manual' as Mode, label: trans('By hand') },
        { value: 'auto' as Mode, label: trans('Automatic') },
    ];

    const dirty = isDirty(state, form);

    const blocked = !!state?.unavailable && form.mode !== 'off';

    async function save(): Promise<void> {
        if (!state || saving) return;
        setSaving(true);
        setErrors({});
        try {
            const body: Record<string, unknown> = { mode: form.mode };
            if (form.mode !== 'off' && state?.nodes) body.nodes = form.nodes;
            if (form.mode === 'manual') body.replicas = form.replicas;
            if (form.mode === 'auto') {
                body.min = form.min;
                body.max = form.max;
                body.cpu_target = form.cpuTarget;
            }
            const answer = await sendJson(onWorkspace(scalingRoutes.update(args)).url, 'PUT', body);
            if (answer.ok) {
                saves.current++;
                setLoadError(null);
                fill(answer.body as unknown as Scaling);
                toast.success(
                    answer.body.jobId
                        ? trans('Changing how many copies :app runs.', {
                              app: service,
                          })
                        : trans('Saved.'),
                );
                schedule();

                return;
            }
            if (answer.status === 422) {
                setErrors(fieldErrors(answer.body));

                return;
            }
            toast.error(describe(answer.status, answer.body));
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setSaving(false);
        }
    }

    function copies(n: number): string {
        return n === 1 ? trans('1 copy') : trans(':count copies', { count: String(n) });
    }

    const summary = (() => {
        const s = state;
        if (!s) return null;
        const elsewhere = (s.nodes ?? []).filter((n) => n.copies > 0);
        // Whole sentences, so each language can order its words.
        const where = (count: number, machine: string): string =>
            count === 1 ? trans('1 copy runs on :machine.', { machine }) : trans(':count copies run on :machine.', { count: String(count), machine });
        const parts = elsewhere.length
            ? [
                  trans(':app runs as :copies on :count machines.', {
                      app: service,
                      copies: copies(s.running),
                      count: String(elsewhere.length + 1),
                  }),
                  where(s.here, machineName),
                  ...elsewhere.map((n) => where(n.copies, n.name)),
              ]
            : [
                  trans(':app runs as :copies on :machine.', {
                      app: service,
                      copies: copies(s.running),
                      machine: machineName,
                  }),
              ];
        if (s.cpu !== null) parts.push(trans('Each uses :cpu% of its CPU.', { cpu: String(s.cpu) }));
        if (s.fits !== null)
            parts.push(
                s.fits === 0
                    ? trans('There’s no memory for another copy.')
                    : trans('Memory for :count more, at about :mb MB each.', {
                          count: String(s.fits),
                          mb: String(s.perCopyMb),
                      }),
            );

        return parts.join(' ');
    })();

    function eventStatus(event: ScalingEvent): {
        status: DashStatus;
        label: string;
    } {
        if (event.jobState === 'queued' || event.jobState === 'running') return { status: 'deploying', label: trans('Changing') };
        if (event.jobState && event.jobState !== 'succeeded') return { status: 'down', label: trans('Failed') };
        switch (event.action) {
            case 'up':
                return { status: 'live', label: trans('Scaled up') };
            case 'down':
                return { status: 'live', label: trans('Scaled down') };
            case 'manual':
                return { status: 'live', label: trans('Changed') };
            case 'refused':
                return { status: 'down', label: trans('Can’t scale') };
            default:
                return { status: 'pending', label: trans('Held steady') };
        }
    }

    function toggleNode(id: number, on: boolean): void {
        patch({ nodes: on ? [...form.nodes, id] : form.nodes.filter((n) => n !== id) });
    }

    return (
        <>
            <DashTray icon="layers-fill" title={trans('Copies')}>
                <div className="flex flex-col px-[18px] pt-1 pb-1">
                    {summary ? <p className="border-b-[0.5px] border-edge-tabs pt-1 pb-2.5 text-[12.5px]/[18px] text-fg-secondary">{summary}</p> : null}
                    {loadError ? (
                        <p className="py-3 text-[12.5px]/[18px] text-status-down">{loadError}</p>
                    ) : state ? (
                        <>
                            <SettingsRow
                                label={trans('Scaling')}
                                hint={
                                    form.mode === 'off'
                                        ? trans('One copy of the app runs, as usual.')
                                        : form.mode === 'manual'
                                          ? trans('Runs as many copies as you set. The proxy shares requests between them.')
                                          : trans('Adds copies when CPU is high and takes them away, one at a time, when it’s been low for ten minutes.')
                                }
                                error={errors.scaling}
                                stack={narrow}
                            >
                                <FilterPills
                                    value={form.mode}
                                    onValueChange={(mode) => patch({ mode })}
                                    options={modes}
                                    label={trans('Scaling')}
                                    inert={saving || !canManage || undefined}
                                    className={cn((saving || !canManage) && 'opacity-60')}
                                />
                            </SettingsRow>

                            {blocked ? <p className="border-b-[0.5px] border-edge-tabs py-2.5 text-[12.5px]/[18px] text-fg-secondary">{state.unavailable}</p> : null}

                            {form.mode === 'manual' ? (
                                <SettingsRow label={trans('Copies')} hint={trans('Between 1 and :max.', { max: String(state.max) })} labelFor="app-scaling-replicas" error={errors.replicas} stack={narrow}>
                                    <div className="dash-field w-[96px]">
                                        <input
                                            id="app-scaling-replicas"
                                            value={form.replicas}
                                            onChange={(event) => patch({ replicas: numberOf(event.target.value) })}
                                            type="number"
                                            min="1"
                                            max={state.max}
                                            className="font-ui-mono text-[12.5px]"
                                            disabled={!canManage || saving || blocked}
                                        />
                                    </div>
                                </SettingsRow>
                            ) : null}

                            {form.mode !== 'off' && state.nodes ? (
                                <SettingsRow
                                    label={trans('Other machines')}
                                    hint={
                                        !state.inProject
                                            ? trans('Copies on other machines share a project’s private network. Add the app to a project to use them.')
                                            : state.nodes.length
                                              ? trans('Copies can also run on these machines of its project, which :machine’s proxy reaches over the private network. Its own machine keeps the domain.', { machine: machineName })
                                              : trans('The project has no other machine whose private network is up.')
                                    }
                                    error={errors.nodes}
                                    stack={true}
                                >
                                    {state.nodes.length ? (
                                        <div className="flex flex-col gap-1.5">
                                            <p className="text-[12px]/[17px] text-fg-muted">
                                                {trans('Copies don’t share files saved on their machine or sessions kept in memory. Keep uploads in object storage and sessions in a database or Redis.')}
                                            </p>
                                            {state.nodes.map((node) => (
                                                <label key={node.id} className="flex items-center gap-2 text-[12.5px]/[18px] text-fg-primary">
                                                    <input
                                                        type="checkbox"
                                                        value={node.id}
                                                        checked={form.nodes.includes(node.id)}
                                                        onChange={(event) => toggleNode(node.id, event.target.checked)}
                                                        disabled={!canManage || saving || blocked || (!node.usable && !form.nodes.includes(node.id))}
                                                    />
                                                    <span>{node.name}</span>
                                                    <span className="text-fg-muted">{node.copies ? copies(node.copies) : (node.reason ?? '')}</span>
                                                    {node.state && node.state !== 'serving' ? (
                                                        <span className={cn('text-fg-muted', ['failed', 'lost'].includes(node.state) && 'text-status-down')} title={node.error ?? undefined}>
                                                            {['failed', 'lost'].includes(node.state) ? trans('not serving') : trans('changing')}
                                                        </span>
                                                    ) : null}
                                                </label>
                                            ))}
                                        </div>
                                    ) : null}
                                </SettingsRow>
                            ) : null}

                            {form.mode === 'auto' ? (
                                <>
                                    <SettingsRow label={trans('Fewest and most copies')} hint={trans('It never goes outside these.')} error={errors.min ?? errors.max} stack={narrow}>
                                        <div className="flex items-center gap-2">
                                            <div className="dash-field w-[72px]">
                                                <input
                                                    value={form.min}
                                                    onChange={(event) => patch({ min: numberOf(event.target.value) })}
                                                    type="number"
                                                    min="1"
                                                    max={state.max}
                                                    aria-label={trans('Fewest copies')}
                                                    className="font-ui-mono text-[12.5px]"
                                                    disabled={!canManage || saving || blocked}
                                                />
                                            </div>
                                            <span className="text-[12.5px] text-fg-muted">{trans('to')}</span>
                                            <div className="dash-field w-[72px]">
                                                <input
                                                    value={form.max}
                                                    onChange={(event) => patch({ max: numberOf(event.target.value) })}
                                                    type="number"
                                                    min="1"
                                                    max={state.max}
                                                    aria-label={trans('Most copies')}
                                                    className="font-ui-mono text-[12.5px]"
                                                    disabled={!canManage || saving || blocked}
                                                />
                                            </div>
                                        </div>
                                    </SettingsRow>
                                    <SettingsRow
                                        label={trans('CPU to aim for')}
                                        hint={trans('Each copy’s share of the CPU it may use: its limit, or one CPU without one.')}
                                        labelFor="app-scaling-target"
                                        error={errors.cpu_target}
                                        stack={narrow}
                                    >
                                        <div className="flex items-center gap-2">
                                            <div className="dash-field w-[72px]">
                                                <input
                                                    id="app-scaling-target"
                                                    value={form.cpuTarget}
                                                    onChange={(event) => patch({ cpuTarget: numberOf(event.target.value) })}
                                                    type="number"
                                                    min="20"
                                                    max="95"
                                                    className="font-ui-mono text-[12.5px]"
                                                    disabled={!canManage || saving || blocked}
                                                />
                                            </div>
                                            <span className="text-[12.5px] text-fg-muted">%</span>
                                        </div>
                                    </SettingsRow>
                                </>
                            ) : null}

                            {canManage ? (
                                <div className="flex items-center justify-end gap-2 py-2.5">
                                    {state.pending ? (
                                        <span className="mr-auto text-[12.5px]/[18px] text-fg-secondary">
                                            {trans('Changing to :copies…', {
                                                copies: copies(state.pending.replicas ?? state.running),
                                            })}
                                        </span>
                                    ) : null}
                                    <DashButton size="sm" variant="primary" label={trans('Save')} loading={saving} disabled={!dirty || blocked || !online} onClick={() => void save()} />
                                </div>
                            ) : null}
                        </>
                    ) : (
                        <p className="py-3 text-[12.5px]/[18px] text-fg-muted">{trans('Loading…')}</p>
                    )}
                </div>
            </DashTray>

            {state ? (
                <DashTray icon="history" title={trans('Scaling log')}>
                    {!state.events.length ? (
                        <p className="px-[18px] pt-1 pb-3 text-[12.5px]/[18px] text-fg-muted">{trans('Every change to the app’s copies, and each time auto-scaling held steady, shows here with why.')}</p>
                    ) : (
                        <DashTable
                            className="border-t-[0.5px] border-edge-row"
                            head={
                                <>
                                    <DashTh icon="activity-fill" width={150} first>
                                        {trans('Decision')}
                                    </DashTh>
                                    <DashTh icon="layers-fill" width={110}>
                                        {trans('Copies')}
                                    </DashTh>
                                    <DashTh icon="info-fill" fill>
                                        {trans('Why')}
                                    </DashTh>
                                    <DashTh icon="history" width={150} className="border-r-0!">
                                        {trans('When')}
                                    </DashTh>
                                </>
                            }
                        >
                            {state.events.map((event) => (
                                <DashTr key={event.id}>
                                    <DashTd first height={52}>
                                        {event.jobId ? (
                                            <button
                                                type="button"
                                                className="flex cursor-pointer items-center rounded-md focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                                title={trans('Open its log')}
                                                onClick={() => onLog?.(event.jobId!, trans('Scaling :app', { app: service }))}
                                            >
                                                <StatusBadge {...eventStatus(event)} />
                                            </button>
                                        ) : (
                                            <StatusBadge {...eventStatus(event)} />
                                        )}
                                    </DashTd>
                                    <DashTd height={52}>
                                        <span className="font-ui-mono text-[12px]/4 text-fg-primary">{event.from === event.to ? event.to : `${event.from} → ${event.to}`}</span>
                                    </DashTd>
                                    <DashTd height={52}>
                                        <span className="flex min-w-0 flex-col py-1.5">
                                            <span className="text-[12.5px]/[18px] text-fg-primary">{event.reason}</span>
                                            {event.jobError ? (
                                                <span className="text-[12px]/4 text-status-down">{event.jobError}</span>
                                            ) : event.by ? (
                                                <span className="text-[12px]/4 text-fg-muted">{trans('By :name', { name: event.by })}</span>
                                            ) : null}
                                        </span>
                                    </DashTd>
                                    <DashTd height={52}>
                                        <span className="flex flex-col">
                                            <span className="text-[12px]/4 text-fg-secondary">{event.at ? timeAgo(event.at) : ''}</span>
                                            {event.repeats > 1 && event.lastAt ? (
                                                <span className="text-[12px]/4 text-fg-muted">
                                                    {trans(':count times, last :when', {
                                                        count: String(event.repeats),
                                                        when: timeAgo(event.lastAt),
                                                    })}
                                                </span>
                                            ) : null}
                                        </span>
                                    </DashTd>
                                </DashTr>
                            ))}
                        </DashTable>
                    )}
                </DashTray>
            ) : null}
        </>
    );
}
