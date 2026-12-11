/** resources/js/components/apps/AppScaling.vue */
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import AppElasticNodes from '@/ui/components/apps/AppElasticNodes';
import type { ElasticProps } from '@/ui/components/apps/AppElasticNodes';
import AppLoadBalancer from '@/ui/components/apps/AppLoadBalancer';
import type { LoadBalancerProps } from '@/ui/components/apps/AppLoadBalancer';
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
import FilledIcon from '@/ui/components/icons/FilledIcon';
import SettingsRow from '@/ui/components/machines/settings/SettingsRow';
import { SelectMenu } from '@/ui/components/ui/select';
import type { SelectMenuOption } from '@/ui/components/ui/select';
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
        memoryTarget: number | null;
        rpsTarget: number | null;
        p95TargetMs: number | null;
        upCooldownSecs: number;
        downCooldownSecs: number;
        maxStep: number;
        coordinatedRollout: boolean;
        sharedStorage: boolean;
        composeService: string | null;
        nodes: number[];
    };
    running: number;
    seen: number;
    unavailable: string | null;
    pending: { id: string; replicas: number | null; state: string } | null;
    fits: number | null;
    perCopyMb: number;
    cpu: number | null;
    memory: number | null;
    rps: number | null;
    p95: number | null;
    hasVolumes: boolean;
    readOnlyVolumes: boolean;
    isCompose: boolean;
    canScaleCompose: boolean;
    composeServices: string[];
    loadBalancer?: LoadBalancerProps;
    elastic?: ElasticProps;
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

/** A number field that may be left blank: blank ('') is off. */
type OptionalNumber = number | '';

type Form = {
    mode: Mode;
    replicas: number;
    min: number;
    max: number;
    cpuTarget: number;
    nodes: number[];
    memoryTarget: OptionalNumber;
    rpsTarget: OptionalNumber;
    p95TargetMs: OptionalNumber;
    upCooldownSecs: number;
    downCooldownSecs: number;
    maxStep: number;
    coordinatedRollout: boolean;
    sharedStorage: boolean;
    composeService: string;
};

// The autoscaler's defaults (Autoscaler::UP_COOLDOWN, DOWN_COOLDOWN and
// AppScaling::DEFAULT_STEP).
const UP_COOLDOWN = 60;
const DOWN_COOLDOWN = 600;
const MAX_STEP = 4;

const optional = (value: OptionalNumber): number | null => (value === '' || Number.isNaN(value) ? null : value);

// Whether any trigger or timing past the defaults is set.
const tuned = (s: Scaling['setting']): boolean =>
    s.memoryTarget !== null || s.rpsTarget !== null || s.p95TargetMs !== null || s.upCooldownSecs !== UP_COOLDOWN || s.downCooldownSecs !== DOWN_COOLDOWN || s.maxStep !== MAX_STEP;

const sameNodes = (a: number[], b: number[]) => a.length === b.length && [...a].sort().every((id, i) => id === [...b].sort()[i]);

// Which of the optional rows show, for the form as it is now.
const showCompose = (state: Scaling | null, form: Form): boolean => !!state?.isCompose && state.canScaleCompose && form.mode !== 'off';
const showSharedStorage = (state: Scaling | null, form: Form): boolean => !!state?.hasVolumes && !state.readOnlyVolumes && form.mode !== 'off';
const showRollout = (form: Form): boolean => form.mode !== 'off' && form.nodes.length > 0;

function isDirty(state: Scaling | null, form: Form): boolean {
    const s = state?.setting;
    if (!s) return false;
    if (form.mode !== s.mode) return true;
    if (form.mode === 'off') return false;
    if (state?.nodes && !sameNodes(form.nodes, s.nodes)) return true;
    if (showRollout(form) && form.coordinatedRollout !== s.coordinatedRollout) return true;
    if (showSharedStorage(state, form) && form.sharedStorage !== s.sharedStorage) return true;
    if (showCompose(state, form) && (form.composeService.trim() || null) !== s.composeService) return true;
    if (form.mode === 'manual') return form.replicas !== s.replicas;

    return (
        form.min !== s.min ||
        form.max !== s.max ||
        form.cpuTarget !== s.cpuTarget ||
        optional(form.memoryTarget) !== s.memoryTarget ||
        optional(form.rpsTarget) !== s.rpsTarget ||
        optional(form.p95TargetMs) !== s.p95TargetMs ||
        form.upCooldownSecs !== s.upCooldownSecs ||
        form.downCooldownSecs !== s.downCooldownSecs ||
        form.maxStep !== s.maxStep
    );
}

// The app can't be scaled as saved, but the form is fixing what stops it:
// a Compose service picked, or its volumes marked as shared storage. The
// panel checks again on save and says if something else still stops it.
function isFixing(state: Scaling | null, form: Form): boolean {
    const s = state?.setting;
    if (!s) return false;
    const picked = form.composeService.trim();

    return (showCompose(state, form) && !!picked && picked !== s.composeService) || (showSharedStorage(state, form) && form.sharedStorage && !s.sharedStorage);
}

/** v-model.number: a number when the text parses as one. */
function numberOf(value: string): number {
    const parsed = parseFloat(value);

    return Number.isNaN(parsed) ? (value as unknown as number) : parsed;
}

/** v-model.number on a field that may be blank: '' when emptied. */
function optionalNumberOf(value: string): OptionalNumber {
    if (value.trim() === '') return '';
    const parsed = parseFloat(value);

    return Number.isNaN(parsed) ? '' : parsed;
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
    const [form, setFormState] = useState<Form>({
        mode: 'off',
        replicas: 2,
        min: 1,
        max: 4,
        cpuTarget: 70,
        nodes: [],
        memoryTarget: '',
        rpsTarget: '',
        p95TargetMs: '',
        upCooldownSecs: UP_COOLDOWN,
        downCooldownSecs: DOWN_COOLDOWN,
        maxStep: MAX_STEP,
        coordinatedRollout: false,
        sharedStorage: false,
        composeService: '',
    });
    const [moreOpen, setMoreOpen] = useState(false);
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
            memoryTarget: next.setting.memoryTarget ?? '',
            rpsTarget: next.setting.rpsTarget ?? '',
            p95TargetMs: next.setting.p95TargetMs ?? '',
            upCooldownSecs: next.setting.upCooldownSecs,
            downCooldownSecs: next.setting.downCooldownSecs,
            maxStep: next.setting.maxStep,
            coordinatedRollout: next.setting.coordinatedRollout,
            sharedStorage: next.setting.sharedStorage,
            composeService: next.setting.composeService ?? '',
        });
        // Open when something in it is set, so nothing set is hidden.
        if (tuned(next.setting)) setMoreOpen(true);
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

    const composeShown = showCompose(state, form);
    const sharedStorageShown = showSharedStorage(state, form);
    const rolloutShown = showRollout(form);

    const blocked = !!state?.unavailable && form.mode !== 'off' && !isFixing(state, form);

    const composeOptions: SelectMenuOption<string>[] = (state?.composeServices ?? []).map((name) => ({ value: name, label: name }));

    async function save(): Promise<void> {
        if (!state || saving) return;
        setSaving(true);
        setErrors({});
        try {
            const body: Record<string, unknown> = { mode: form.mode };
            if (form.mode !== 'off' && state?.nodes) body.nodes = form.nodes;
            if (form.mode !== 'off') {
                body.coordinated_rollout = rolloutShown ? form.coordinatedRollout : false;
                if (sharedStorageShown) body.shared_storage = form.sharedStorage;
                if (composeShown) body.compose_service = form.composeService.trim() || null;
            }
            if (form.mode === 'manual') body.replicas = form.replicas;
            if (form.mode === 'auto') {
                body.min = form.min;
                body.max = form.max;
                body.cpu_target = form.cpuTarget;
                body.memory_target = optional(form.memoryTarget);
                body.rps_target = optional(form.rpsTarget);
                body.p95_target_ms = optional(form.p95TargetMs);
                body.up_cooldown_secs = form.upCooldownSecs;
                body.down_cooldown_secs = form.downCooldownSecs;
                body.max_step = form.maxStep;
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

    // The load balancer saved or synced: it answers with the whole tab.
    function balancerUpdated(body: Record<string, unknown>): void {
        saves.current++;
        setLoadError(null);
        const next = body as unknown as Scaling;
        if (!isDirty(now.current.state, now.current.form)) fill(next);
        else setState(next);
        schedule();
    }

    const showBalancer = !!state?.loadBalancer && (state.setting.mode !== 'off' || state.loadBalancer.state !== 'idle');

    const showElastic = !!state?.elastic && (state.setting.mode !== 'off' || state.elastic.setting.enabled || state.elastic.nodes.length > 0);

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
        if (s.cpu !== null && s.memory !== null)
            parts.push(
                trans('Each uses :cpu% of its CPU and :memory% of its memory.', {
                    cpu: String(s.cpu),
                    memory: String(s.memory),
                }),
            );
        else if (s.cpu !== null) parts.push(trans('Each uses :cpu% of its CPU.', { cpu: String(s.cpu) }));
        else if (s.memory !== null) parts.push(trans('Each uses :memory% of its memory.', { memory: String(s.memory) }));
        if (s.rps !== null)
            parts.push(
                trans('Each serves about :rps requests a second.', {
                    rps: String(s.rps < 10 ? Math.round(s.rps * 10) / 10 : Math.round(s.rps)),
                }),
            );
        if (s.p95 !== null) parts.push(trans('95% of requests finish within :ms ms.', { ms: String(Math.round(s.p95)) }));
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
                                          : trans('Adds copies when usage is high and takes them away, one at a time, after the scale-down wait.')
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

                            {composeShown ? (
                                <SettingsRow
                                    label={trans('Service to scale')}
                                    hint={trans('The stateless web or API service in the Compose stack that runs as copies.')}
                                    labelFor="app-scaling-compose"
                                    error={errors.compose_service}
                                    stack={narrow}
                                >
                                    {composeOptions.length ? (
                                        <SelectMenu<string>
                                            id="app-scaling-compose"
                                            value={form.composeService}
                                            options={composeOptions}
                                            placeholder={trans('Pick a service')}
                                            disabled={!canManage || saving}
                                            className="h-[30px] w-[200px] rounded-[7px] border-[0.5px] border-edge-card bg-surface-field pr-[9px] pl-2.5 text-[13px]/5 text-fg-primary shadow-field"
                                            onValueChange={(composeService) => patch({ composeService })}
                                        />
                                    ) : (
                                        <div className="dash-field w-[200px]">
                                            <input
                                                id="app-scaling-compose"
                                                value={form.composeService}
                                                onChange={(event) => patch({ composeService: event.target.value })}
                                                type="text"
                                                maxLength={63}
                                                placeholder="web"
                                                className="font-ui-mono text-[12.5px]"
                                                spellCheck={false}
                                                autoComplete="off"
                                                disabled={!canManage || saving}
                                            />
                                        </div>
                                    )}
                                </SettingsRow>
                            ) : null}

                            {state.hasVolumes && state.readOnlyVolumes && form.mode !== 'off' ? (
                                <p className="border-b-[0.5px] border-edge-tabs py-2.5 text-[12.5px]/[18px] text-fg-muted">{trans('Its volumes are all read-only, so copies can share them safely.')}</p>
                            ) : sharedStorageShown ? (
                                <SettingsRow label={trans('Volumes')} hint={trans('Only when every copy reaches the same storage, like NFS.')} error={errors.shared_storage} stack={true}>
                                    <label className="flex items-center gap-2 text-[12.5px]/[18px] text-fg-primary">
                                        <input type="checkbox" checked={form.sharedStorage} onChange={(event) => patch({ sharedStorage: event.target.checked })} disabled={!canManage || saving} />
                                        {trans('Volumes use shared external storage across machines')}
                                    </label>
                                </SettingsRow>
                            ) : null}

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
                                                            {['failed', 'lost'].includes(node.state) ? trans('not serving') : node.state === 'roll_staged' ? trans('staged') : trans('changing')}
                                                        </span>
                                                    ) : null}
                                                </label>
                                            ))}
                                        </div>
                                    ) : null}
                                </SettingsRow>
                            ) : null}

                            {rolloutShown ? (
                                <SettingsRow
                                    label={trans('Releases')}
                                    hint={trans('Each machine starts the new release first, then all switch at once.')}
                                    error={errors.coordinated_rollout}
                                    stack={true}
                                >
                                    <label className="flex items-center gap-2 text-[12.5px]/[18px] text-fg-primary">
                                        <input
                                            type="checkbox"
                                            checked={form.coordinatedRollout}
                                            onChange={(event) => patch({ coordinatedRollout: event.target.checked })}
                                            disabled={!canManage || saving || blocked}
                                        />
                                        {trans('Stage new releases on every machine before switching traffic')}
                                    </label>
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

                                    <div className="border-b-[0.5px] border-edge-tabs py-2.5">
                                        <button
                                            type="button"
                                            className="flex cursor-pointer items-center gap-1.5 rounded-md text-[12.5px]/[18px] text-fg-secondary hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                            aria-expanded={moreOpen}
                                            aria-controls="app-scaling-more"
                                            onClick={() => setMoreOpen(!moreOpen)}
                                        >
                                            <FilledIcon name="chevron-right" size={12} className={cn('text-fg-muted transition-transform duration-150', moreOpen && 'rotate-90')} />
                                            {trans('More triggers and timing')}
                                        </button>
                                    </div>
                                    {moreOpen ? (
                                        <div id="app-scaling-more">
                                    <SettingsRow label={trans('Memory to aim for')} hint={trans('Adds copies when memory use passes it too. Blank is off.')} labelFor="app-scaling-memory" error={errors.memory_target} stack={narrow}>
                                        <div className="flex items-center gap-2">
                                            <div className="dash-field w-[72px]">
                                                <input
                                                    id="app-scaling-memory"
                                                    value={form.memoryTarget}
                                                    onChange={(event) => patch({ memoryTarget: optionalNumberOf(event.target.value) })}
                                                    type="number"
                                                    min="30"
                                                    max="95"
                                                    placeholder={trans('Off')}
                                                    className="font-ui-mono text-[12.5px]"
                                                    disabled={!canManage || saving || blocked}
                                                />
                                            </div>
                                            <span className="text-[12.5px] text-fg-muted">%</span>
                                        </div>
                                    </SettingsRow>
                                    <SettingsRow label={trans('Requests per copy')} hint={trans('Requests a second each copy should take. Blank is off.')} labelFor="app-scaling-rps" error={errors.rps_target} stack={narrow}>
                                        <div className="flex items-center gap-2">
                                            <div className="dash-field w-[96px]">
                                                <input
                                                    id="app-scaling-rps"
                                                    value={form.rpsTarget}
                                                    onChange={(event) => patch({ rpsTarget: optionalNumberOf(event.target.value) })}
                                                    type="number"
                                                    min="5"
                                                    max="100000"
                                                    placeholder={trans('Off')}
                                                    className="font-ui-mono text-[12.5px]"
                                                    disabled={!canManage || saving || blocked}
                                                />
                                            </div>
                                            <span className="text-[12.5px] text-fg-muted">{trans('req/s')}</span>
                                        </div>
                                    </SettingsRow>
                                    <SettingsRow label={trans('p95 response time')} hint={trans('Adds copies when 1 in 20 requests is slower than this. Blank is off.')} labelFor="app-scaling-p95" error={errors.p95_target_ms} stack={narrow}>
                                        <div className="flex items-center gap-2">
                                            <div className="dash-field w-[96px]">
                                                <input
                                                    id="app-scaling-p95"
                                                    value={form.p95TargetMs}
                                                    onChange={(event) => patch({ p95TargetMs: optionalNumberOf(event.target.value) })}
                                                    type="number"
                                                    min="50"
                                                    max="30000"
                                                    placeholder={trans('Off')}
                                                    className="font-ui-mono text-[12.5px]"
                                                    disabled={!canManage || saving || blocked}
                                                />
                                            </div>
                                            <span className="text-[12.5px] text-fg-muted">{trans('ms')}</span>
                                        </div>
                                    </SettingsRow>
                                    <SettingsRow label={trans('Wait after adding')} hint={trans('Before it adds more copies. 30 to 600 seconds.')} labelFor="app-scaling-up-cooldown" error={errors.up_cooldown_secs} stack={narrow}>
                                        <div className="flex items-center gap-2">
                                            <div className="dash-field w-[96px]">
                                                <input
                                                    id="app-scaling-up-cooldown"
                                                    value={form.upCooldownSecs}
                                                    onChange={(event) => patch({ upCooldownSecs: numberOf(event.target.value) })}
                                                    type="number"
                                                    min="30"
                                                    max="600"
                                                    className="font-ui-mono text-[12.5px]"
                                                    disabled={!canManage || saving || blocked}
                                                />
                                            </div>
                                            <span className="text-[12.5px] text-fg-muted">{trans('seconds')}</span>
                                        </div>
                                    </SettingsRow>
                                    <SettingsRow label={trans('Wait before removing')} hint={trans('How long load stays low before a copy goes. 120 to 3600 seconds.')} labelFor="app-scaling-down-cooldown" error={errors.down_cooldown_secs} stack={narrow}>
                                        <div className="flex items-center gap-2">
                                            <div className="dash-field w-[96px]">
                                                <input
                                                    id="app-scaling-down-cooldown"
                                                    value={form.downCooldownSecs}
                                                    onChange={(event) => patch({ downCooldownSecs: numberOf(event.target.value) })}
                                                    type="number"
                                                    min="120"
                                                    max="3600"
                                                    className="font-ui-mono text-[12.5px]"
                                                    disabled={!canManage || saving || blocked}
                                                />
                                            </div>
                                            <span className="text-[12.5px] text-fg-muted">{trans('seconds')}</span>
                                        </div>
                                    </SettingsRow>
                                    <SettingsRow label={trans('Most copies added at once')} hint={trans('Between 1 and 10.')} labelFor="app-scaling-step" error={errors.max_step} stack={narrow}>
                                        <div className="dash-field w-[72px]">
                                                <input
                                                    id="app-scaling-step"
                                                    value={form.maxStep}
                                                    onChange={(event) => patch({ maxStep: numberOf(event.target.value) })}
                                                    type="number"
                                                    min="1"
                                                    max="10"
                                                    className="font-ui-mono text-[12.5px]"
                                                    disabled={!canManage || saving || blocked}
                                                />
                                            </div>
                                    </SettingsRow>
                                        </div>
                                    ) : null}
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

            {showBalancer && state?.loadBalancer ? (
                <AppLoadBalancer
                    service={service}
                    workspaceSlug={workspaceSlug}
                    machineId={machineId}
                    canManage={canManage}
                    online={online}
                    loadBalancer={state.loadBalancer}
                    onUpdated={balancerUpdated}
                />
            ) : null}

            {showElastic && state?.elastic ? (
                <AppElasticNodes
                    service={service}
                    workspaceSlug={workspaceSlug}
                    machineId={machineId}
                    canManage={canManage}
                    online={online}
                    elastic={state.elastic}
                    onUpdated={balancerUpdated}
                />
            ) : null}
        </>
    );
}
