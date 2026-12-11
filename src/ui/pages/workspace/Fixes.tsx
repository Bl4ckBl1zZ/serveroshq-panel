/** resources/js/pages/workspace/Fixes.vue */
import { ArrowDown, ArrowUp, Check, ChevronDown, Minus, Plus, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { CSSProperties, FormEvent, MouseEvent } from 'react';
import FixShockwave from '@/ui/components/fixes/FixShockwave';
import type { FixShockwaveHandle } from '@/ui/components/fixes/FixShockwave';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { SelectMenu } from '@/ui/components/ui/select';
import WorkspacePage from '@/ui/components/workspace/WorkspacePage';
import { appButtonClasses } from '@/ui/lib/appButton';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, router, useForm, usePage } from '@/ui/lib/inertia';
import { renderMarkdown } from '@/ui/lib/markdown';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import fixesRoutes from '@/ui/routes/workspace/fixes';
import settingsRoutes from '@/ui/routes/workspace/settings';

type State = 'investigating' | 'needs_approval' | 'nothing_to_do' | 'running' | 'fixed' | 'failed' | 'declined' | 'error';

type FixRow = {
    id: number;
    title: string;
    state: State;
    machine: string;
    service: string | null;
    createdAt: string;
};

type Step = {
    type: string;
    service: string;
    service_name: string;
    command?: string;
    workflow?: number;
    why: string;
    label: string;
    result: { state: string; message?: string; log?: string[]; run?: number } | null;
};

type Detail = {
    id: number;
    title: string | null;
    state: State;
    machine: string;
    service: string | null;
    note: string | null;
    cause: string | null;
    explanation: string | null;
    confidence: 'low' | 'medium' | 'high' | null;
    model: string | null;
    error: string | null;
    steps: Step[];
    logs: string[];
    errors: string[];
    by: string | null;
    decidedBy: string | null;
    createdAt: string;
    decidedAt: string | null;
    finishedAt: string | null;
};

type Allowance = {
    used: number;
    limit: number;
    ownKey: boolean;
    ownKeyLimit: number;
    resetsAt: string | null;
};

type MachineOption = {
    id: number;
    name: string;
    services: { key: string; name: string; status: string | null }[];
};

type Props = {
    fixes: FixRow[];
    selected: Detail | null;
    machines: MachineOption[];
    can: { start: boolean; approve: boolean };
    twoFactor: boolean;
    planAllows: boolean;
    allowed: string[];
    allowance: Allowance;
};

const WAITING: State[] = ['needs_approval'];
const ACTIVE: State[] = ['investigating', 'running'];

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';
const field = 'h-9 w-full rounded-md border border-(--ds-border) bg-transparent px-3 text-[13px]/5';

const tone: Record<State, string> = {
    investigating: 'text-(--ds-blue)',
    needs_approval: 'text-(--ds-amber)',
    nothing_to_do: 'text-(--ds-text-faint)',
    running: 'text-(--ds-blue)',
    fixed: 'text-(--ds-green)',
    failed: 'text-(--ds-red)',
    declined: 'text-(--ds-text-faint)',
    error: 'text-(--ds-red)',
};

function stateLabels(): Record<State, string> {
    return {
        investigating: trans('Looking into it'),
        needs_approval: trans('Needs your approval'),
        nothing_to_do: trans('Nothing to run'),
        running: trans('Running the fix'),
        fixed: trans('Fixed'),
        failed: trans('The fix didn’t work'),
        declined: trans('Turned down'),
        error: trans('The agent got stuck'),
    };
}

function dayLabel(iso: string): string {
    const d = new Date(iso);
    const today = new Date();
    const days = Math.round((new Date(today.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
    if (days === 0) return trans('Today');
    if (days === 1) return trans('Yesterday');

    return d.toLocaleDateString(undefined, {
        weekday: 'long',
        day: 'numeric',
        month: 'short',
    });
}

function shortDate(iso: string): string {
    const d = new Date(iso);
    const today = new Date();

    return d.toDateString() === today.toDateString()
        ? d.toLocaleTimeString(undefined, {
              hour: '2-digit',
              minute: '2-digit',
          })
        : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }).toLowerCase();
}

function longDate(iso: string): string {
    return new Date(iso).toLocaleString(undefined, {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
    });
}

function glowFor(state: State | undefined): string {
    switch (state) {
        case 'fixed':
            return 'rgb(34 197 94 / 0.16)';
        case 'needs_approval':
            return 'rgb(245 158 11 / 0.12)';
        case 'failed':
        case 'error':
            return 'rgb(239 68 68 / 0.13)';
        case 'running':
        case 'investigating':
            return 'rgb(0 229 214 / 0.13)';
        default:
            return 'transparent';
    }
}

export default function Fixes({ fixes, selected, machines, can, twoFactor, planAllows, allowed, allowance }: Props) {
    const page = usePage<{ workspace: { slug: string } }>();
    const slug = page.props.workspace.slug;
    const mcpHref = onWorkspace(settingsRoutes.mcp(slug)).url;
    // Day groups and times follow the browser's clock and locale: shown once mounted.
    const mounted = useMounted();

    const waiting = fixes.filter((f) => WAITING.includes(f.state));
    const active = fixes.filter((f) => ACTIVE.includes(f.state));
    const past: { label: string; items: FixRow[] }[] = [];
    for (const f of fixes.filter((f) => !WAITING.includes(f.state) && !ACTIVE.includes(f.state))) {
        const label = mounted ? dayLabel(f.createdAt) : '';
        const group = past.find((g) => g.label === label);
        if (group) group.items.push(f);
        else past.push({ label, items: [f] });
    }
    const ordered = [...waiting, ...active, ...past.flatMap((g) => g.items)];
    const when = (iso: string, format: (iso: string) => string) => (mounted ? format(iso) : '');

    function open(id: number): void {
        router.get(
            onWorkspace(fixesRoutes.index(slug)).url,
            { fix: id },
            {
                preserveState: true,
                preserveScroll: true,
                only: ['selected', 'fixes'],
            },
        );
    }
    const index = ordered.findIndex((f) => f.id === selected?.id);
    function step(by: 1 | -1): void {
        const next = ordered[index + by];
        if (next) open(next.id);
    }

    const busy = (selected?.state !== undefined && ACTIVE.includes(selected.state)) || fixes.some((f) => ACTIVE.includes(f.state));
    useEffect(() => {
        if (!busy) return;
        const timer = setInterval(() => router.reload({ only: ['fixes', 'selected'] }), 2500);
        return () => clearInterval(timer);
    }, [busy]);

    const panel = useRef<HTMLElement | null>(null);
    const wave = useRef<FixShockwaveHandle>(null);
    const [deciding, setDeciding] = useState(false);
    const [decideError, setDecideError] = useState<string | null>(null);
    const [content, setContent] = useState<HTMLElement | null>(null);
    // preserveState keeps the error across fixes: drop it when another fix is opened.
    const [errorFor, setErrorFor] = useState(selected?.id);
    if (errorFor !== selected?.id) {
        setErrorFor(selected?.id);
        setDecideError(null);
    }
    function approve(event: MouseEvent<HTMLButtonElement>): void {
        if (!selected || deciding) return;
        setDeciding(true);
        setDecideError(null);
        const rect = panel.current?.getBoundingClientRect();
        const x = rect ? event.clientX - rect.left : 0;
        const y = rect ? event.clientY - rect.top : 0;
        const id = selected.id;
        const shown = wave.current?.play(x, y) ?? {
            peak: Promise.resolve(),
            done: Promise.resolve(),
        };
        void shown.peak.then(() =>
            router.post(
                onWorkspace(fixesRoutes.approve({ workspace: slug, fix: id })).url,
                {},
                {
                    preserveScroll: true,
                    preserveState: true,
                    onError: (errors) => setDecideError(errors.approve ?? trans('It couldn’t be approved.')),
                    onFinish: () => void shown.done.then(() => setDeciding(false)),
                },
            ),
        );
    }
    function decline(): void {
        if (!selected || deciding) return;
        setDeciding(true);
        setDecideError(null);
        router.post(
            onWorkspace(
                fixesRoutes.decline({
                    workspace: slug,
                    fix: selected.id,
                }),
            ).url,
            {},
            {
                preserveScroll: true,
                preserveState: true,
                onFinish: () => setDeciding(false),
            },
        );
    }

    const outOfAllowance = allowance.used >= allowance.limit;
    const backAt =
        allowance.resetsAt && mounted
            ? new Date(allowance.resetsAt).toLocaleTimeString(undefined, {
                  hour: '2-digit',
                  minute: '2-digit',
              })
            : null;
    const usedUp = outOfAllowance
        ? trans('You’ve used this hour’s :limit investigations.', {
              limit: String(allowance.limit),
          }) +
          ' ' +
          (backAt ? trans('You can ask again at :time.', { time: backAt }) : trans('You can ask again soon.'))
        : null;
    useEffect(() => {
        const at = allowance.resetsAt;
        if (!at) return;
        const wait = new Date(at).getTime() - Date.now() + 1500;
        const timer = setTimeout(() => router.reload({ only: ['allowance'] }), Math.max(1000, Math.min(wait, 3_600_000)));
        return () => clearTimeout(timer);
    }, [allowance.resetsAt]);

    const [asking, setAsking] = useState(false);
    const form = useForm({ machine: '' as string | number, service: '', note: '' });
    const limitError = (form.errors as Record<string, string | undefined>).limit ?? null;
    const chosenMachine = machines.find((m) => String(m.id) === String(form.data.machine));
    const machineOptions = machines.map((m) => ({ value: m.id, label: m.name }));
    const serviceOptions = [
        { value: '', label: trans('The whole machine') },
        ...(chosenMachine?.services ?? []).map((s) => ({
            value: s.key,
            label: s.name + (s.status && s.status !== 'running' ? ` (${s.status})` : ''),
        })),
    ];
    function startAsking(machine?: number, service?: string): void {
        form.reset();
        form.clearErrors();
        const only = machines.length === 1 ? machines[0].id : '';
        form.setData({ machine: machine ?? only, service: service ?? '', note: '' });
        setAsking(true);
    }
    // onMounted: ?machine=&service= opens the form for that machine (from a machine or service page).
    const askFromQuery = useRef(() => {
        const query = new URLSearchParams(window.location.search);
        const machine = machines.find((m) => String(m.id) === query.get('machine'));
        if (!can.start || !machine) return;
        const service = query.get('service');
        startAsking(machine.id, service && machine.services.some((s) => s.key === service) ? service : undefined);
        window.history.replaceState(window.history.state, '', window.location.pathname);
    });
    useEffect(() => askFromQuery.current(), []);

    function submit(event: FormEvent): void {
        event.preventDefault();
        form.post(onWorkspace(fixesRoutes.store(slug)).url, {
            preserveScroll: true,
            onSuccess: () => setAsking(false),
        });
    }

    const stateLabel = stateLabels();
    const glow = glowFor(selected?.state);

    const [showDiagnosis, setShowDiagnosis] = useState(true);
    const [showEvidence, setShowEvidence] = useState(false);
    // renderMarkdown sanitises in the browser only (DOMPurify): rendered once mounted.
    const explanation = selected?.explanation && mounted ? renderMarkdown(selected.explanation, true) : '';

    return (
        <>
            <Head title={trans('Fixes')} />
            <WorkspacePage
                title={trans('Fixes')}
                description={trans(
                    'The agent reads a machine’s logs and state, explains what’s wrong and proposes a fix. Nothing runs until you approve it.',
                )}
                actions={
                    <>
                        {can.start && outOfAllowance ? (
                            <span className="text-[12.5px]/5 text-(--ds-text-muted)">
                                {backAt
                                    ? trans(':used of :limit used · back at :time', {
                                          used: String(allowance.used),
                                          limit: String(allowance.limit),
                                          time: backAt,
                                      })
                                    : trans(':used of :limit used', {
                                          used: String(allowance.used),
                                          limit: String(allowance.limit),
                                      })}
                            </span>
                        ) : null}
                        {can.start ? (
                            <button
                                type="button"
                                className={appButtonClasses('primary', 'md', focusRing)}
                                disabled={outOfAllowance}
                                title={usedUp ?? undefined}
                                onClick={() => startAsking()}
                            >
                                <Plus className="size-4" />
                                {trans('Look into something')}
                            </button>
                        ) : null}
                    </>
                }
            >
                <div className="fixes-page grid h-[calc(100dvh-17.5rem)] min-h-[560px] overflow-hidden rounded-xl border border-(--ds-border) bg-(--ds-surface,transparent) md:grid-cols-[minmax(17rem,22rem)_minmax(0,1fr)]">
                    <nav className="flex flex-col gap-0.5 overflow-y-auto border-b border-(--ds-border) p-3 md:border-r md:border-b-0" aria-label={trans('Fixes')}>
                        {!fixes.length ? (
                            <p className="px-3 py-10 text-center text-[13px]/5 text-(--ds-text-muted)">
                                {can.start
                                    ? trans('Nothing yet. When something looks wrong on a machine, ask the agent to look into it.')
                                    : planAllows
                                      ? trans('Nothing yet.')
                                      : trans('The server agent isn’t available on this workspace.')}
                            </p>
                        ) : null}

                        {waiting.length || active.length ? (
                            <>
                                <p className="flex items-center gap-2 px-3 pt-2 pb-1.5 text-[13px]/5 font-medium text-(--ds-amber)">
                                    <span className="h-3.5 w-[3px] rounded-full bg-(--ds-amber)" aria-hidden="true" />
                                    {waiting.length ? trans('Needs you') : trans('Going on now')}
                                </p>
                                {[...waiting, ...active].map((f) => (
                                    <button
                                        key={f.id}
                                        type="button"
                                        className={cn(
                                            'flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-(--ds-row-hover)',
                                            focusRing,
                                            selected?.id === f.id ? 'bg-(--ds-row-hover)' : '',
                                        )}
                                        onClick={() => open(f.id)}
                                    >
                                        <span className={cn('fix-state-icon shrink-0', tone[f.state], ACTIVE.includes(f.state) ? 'is-busy' : '')} aria-hidden="true" />
                                        <span className="min-w-0 flex-1 truncate text-[14px]/5">{f.title}</span>
                                        <span className="shrink-0 text-[12.5px]/5 text-(--ds-text-faint)">{when(f.createdAt, shortDate)}</span>
                                    </button>
                                ))}
                            </>
                        ) : null}

                        {past.length ? (
                            <>
                                <p className={cn('fix-past my-3 flex items-center gap-3 px-1 text-[12.5px]/5 text-(--ds-text-faint)', waiting.length || active.length ? '' : 'mt-1')}>
                                    <span className="fix-wave flex-1" aria-hidden="true" />
                                    {trans('Past')}
                                    <span className="fix-wave flex-1" aria-hidden="true" />
                                </p>
                                {past.map((g) => (
                                    <div key={g.label} className="mb-3 flex flex-col gap-0.5">
                                        <p className="flex items-center justify-between px-3 pt-1 pb-1 text-[12.5px]/5 text-(--ds-text-muted)">
                                            <span>{g.label}</span>
                                            <span className="text-(--ds-text-faint)">{g.items.length}</span>
                                        </p>
                                        {g.items.map((f) => (
                                            <button
                                                key={f.id}
                                                type="button"
                                                className={cn(
                                                    'flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-(--ds-row-hover)',
                                                    focusRing,
                                                    selected?.id === f.id ? 'bg-(--ds-row-hover)' : '',
                                                )}
                                                onClick={() => open(f.id)}
                                            >
                                                <span className={cn('grid size-[18px] shrink-0 place-items-center rounded-full', tone[f.state])} aria-hidden="true">
                                                    {f.state === 'fixed' ? (
                                                        <Check className="size-3.5" strokeWidth={3} />
                                                    ) : f.state === 'failed' || f.state === 'error' ? (
                                                        <X className="size-3.5" strokeWidth={3} />
                                                    ) : (
                                                        <Minus className="size-3.5" strokeWidth={3} />
                                                    )}
                                                </span>
                                                <span className="min-w-0 flex-1 truncate text-[14px]/5 text-(--ds-text-secondary)">{f.title}</span>
                                                <span className="shrink-0 text-[12.5px]/5 text-(--ds-text-faint)">{when(f.createdAt, shortDate)}</span>
                                            </button>
                                        ))}
                                    </div>
                                ))}
                            </>
                        ) : null}
                    </nav>

                    <section ref={panel} className="relative isolate flex min-w-0 flex-col overflow-hidden">
                        <div className="fix-glow pointer-events-none absolute inset-0 -z-10" style={{ '--fix-glow': glow } as CSSProperties} aria-hidden="true" />
                        <FixShockwave ref={wave} target={content} />

                        {!selected ? (
                            <div className="grid flex-1 place-items-center p-10 text-[13px]/5 text-(--ds-text-faint)">{trans('Choose a fix to see what the agent found.')}</div>
                        ) : (
                            <>
                                <div className="flex items-center gap-1 px-4 pt-3">
                                    <button type="button" className={appButtonClasses('quiet', 'sm', focusRing)} disabled={index <= 0} aria-label={trans('Newer')} onClick={() => step(-1)}>
                                        <ArrowUp className="size-4" />
                                    </button>
                                    <button
                                        type="button"
                                        className={appButtonClasses('quiet', 'sm', focusRing)}
                                        disabled={index >= ordered.length - 1}
                                        aria-label={trans('Older')}
                                        onClick={() => step(1)}
                                    >
                                        <ArrowDown className="size-4" />
                                    </button>
                                    <span className={cn('ml-auto text-[12.5px]/5', tone[selected.state])}>{stateLabel[selected.state]}</span>
                                </div>

                                <div ref={setContent} className="flex-1 overflow-y-auto px-6 pt-6 pb-8 sm:px-12">
                                    <div className="flex items-start justify-between gap-6">
                                        <span className="grid size-14 place-items-center rounded-2xl bg-(--ds-hover)" aria-hidden="true">
                                            <span className={cn('fix-state-icon is-large', tone[selected.state], ACTIVE.includes(selected.state) ? 'is-busy' : '')} />
                                        </span>
                                        <span className="pt-2 text-[13px]/5 text-(--ds-text-muted)">{when(selected.createdAt, longDate)}</span>
                                    </div>
                                    <h2 className="mt-4 text-[24px]/8 font-semibold tracking-[-0.01em]">
                                        {selected.title ? (
                                            <span>{selected.title}</span>
                                        ) : (
                                            <span className="fix-shimmer">
                                                {trans('Looking into :what', {
                                                    what: selected.service ?? selected.machine,
                                                })}
                                            </span>
                                        )}
                                    </h2>

                                    <button
                                        type="button"
                                        className={cn('mt-7 flex cursor-pointer items-center gap-1 text-[13px]/5 font-medium text-(--ds-text-secondary)', focusRing)}
                                        aria-expanded={showDiagnosis}
                                        onClick={() => setShowDiagnosis(!showDiagnosis)}
                                    >
                                        {trans('Diagnosis')}
                                        <ChevronDown className={cn('size-3.5 transition-transform', showDiagnosis ? '' : '-rotate-90')} />
                                    </button>
                                    {showDiagnosis ? (
                                        <dl className="mt-3 grid grid-cols-[8.5rem_minmax(0,1fr)] gap-x-6 gap-y-2.5 text-[14px]/6">
                                            <dt className="text-(--ds-text-muted)">{trans('Machine')}</dt>
                                            <dd>{selected.machine}</dd>
                                            {selected.service ? (
                                                <>
                                                    <dt className="text-(--ds-text-muted)">{trans('Service')}</dt>
                                                    <dd>{selected.service}</dd>
                                                </>
                                            ) : null}
                                            {selected.cause ? (
                                                <>
                                                    <dt className="text-(--ds-text-muted)">{trans('Cause')}</dt>
                                                    <dd>{selected.cause}</dd>
                                                </>
                                            ) : null}
                                            {selected.confidence ? (
                                                <>
                                                    <dt className="text-(--ds-text-muted)">{trans('How sure')}</dt>
                                                    <dd className="flex items-center gap-2">
                                                        <span className="flex gap-0.5" aria-hidden="true">
                                                            {[1, 2, 3].map((n) => (
                                                                <span
                                                                    key={n}
                                                                    className={cn(
                                                                        'h-2 w-4 rounded-full',
                                                                        n <= { low: 1, medium: 2, high: 3 }[selected.confidence!] ? 'bg-(--ds-text)' : 'bg-(--ds-border)',
                                                                    )}
                                                                />
                                                            ))}
                                                        </span>
                                                        {
                                                            {
                                                                low: trans('Not very'),
                                                                medium: trans('Fairly'),
                                                                high: trans('Very'),
                                                            }[selected.confidence]
                                                        }
                                                    </dd>
                                                </>
                                            ) : null}
                                            {selected.note ? (
                                                <>
                                                    <dt className="text-(--ds-text-muted)">{trans('You said')}</dt>
                                                    <dd className="text-(--ds-text-secondary)">{selected.note}</dd>
                                                </>
                                            ) : null}
                                            <dt className="text-(--ds-text-muted)">{trans('Agent')}</dt>
                                            <dd className="text-(--ds-text-secondary)">
                                                ServerOS
                                                {selected.model ? (
                                                    <span>
                                                        {' '}
                                                        · <code className="font-ui-mono text-[12.5px]">{selected.model}</code>
                                                    </span>
                                                ) : null}
                                            </dd>
                                        </dl>
                                    ) : null}

                                    {selected.state === 'investigating' ? (
                                        <p className="fix-shimmer mt-8 text-[15px]/6">{trans('Reading the logs…')}</p>
                                    ) : selected.state === 'error' ? (
                                        <p className="mt-8 text-[14px]/6 text-(--ds-red)">{selected.error}</p>
                                    ) : null}
                                    {explanation ? <div className="fix-prose mt-8 text-[15px]/7 text-(--ds-text-secondary)" dangerouslySetInnerHTML={{ __html: explanation }} /> : null}

                                    {selected.steps.length ? (
                                        <>
                                            <h3 className="mt-9 text-[13px]/5 font-medium text-(--ds-text-secondary)">
                                                {selected.state === 'needs_approval' ? trans('What it wants to do') : trans('What it did')}
                                            </h3>
                                            <ol className="mt-3 flex flex-col gap-2">
                                                {selected.steps.map((s, i) => (
                                                    <li key={i} className="rounded-xl border border-(--ds-border) px-4 py-3">
                                                        <div className="flex items-center gap-3">
                                                            <span
                                                                className={cn(
                                                                    'grid size-6 shrink-0 place-items-center rounded-full text-[12px]/4 font-semibold',
                                                                    s.result?.state === 'succeeded'
                                                                        ? 'bg-(--ds-green)/15 text-(--ds-green)'
                                                                        : s.result?.state === 'failed'
                                                                          ? 'bg-(--ds-red)/15 text-(--ds-red)'
                                                                          : s.result?.state === 'running'
                                                                            ? 'fix-step-busy bg-(--ds-blue)/15 text-(--ds-blue)'
                                                                            : 'bg-(--ds-hover) text-(--ds-text-muted)',
                                                                )}
                                                            >
                                                                {s.result?.state === 'succeeded' ? (
                                                                    <Check className="size-3.5" strokeWidth={3} />
                                                                ) : s.result?.state === 'failed' ? (
                                                                    <X className="size-3.5" strokeWidth={3} />
                                                                ) : (
                                                                    i + 1
                                                                )}
                                                            </span>
                                                            <span className="min-w-0 flex-1 text-[14px]/5">
                                                                <span className="font-medium">{s.label}</span>
                                                                <span className="text-(--ds-text-muted)"> · {s.service_name}</span>
                                                                {s.workflow && s.result?.run ? (
                                                                    <a href={workspacePath(`/workflows/${s.workflow}?run=${s.result.run}`)} className="ml-2 text-[13px]/5 text-dash-blue hover:underline">
                                                                        {trans('See its run')}
                                                                    </a>
                                                                ) : null}
                                                            </span>
                                                        </div>
                                                        {s.command ? (
                                                            <code className="mt-2.5 block rounded-lg bg-(--ds-hover) px-3 py-2 font-ui-mono text-[12.5px]/5 break-all whitespace-pre-wrap">
                                                                $ {s.command}
                                                            </code>
                                                        ) : null}
                                                        {s.why ? <p className="mt-2 pl-9 text-[13px]/5 text-(--ds-text-muted)">{s.why}</p> : null}
                                                        {s.result?.state === 'failed' && s.result.message ? (
                                                            <p className="mt-2 pl-9 text-[13px]/5 text-(--ds-red)">{s.result.message}</p>
                                                        ) : null}
                                                    </li>
                                                ))}
                                            </ol>
                                        </>
                                    ) : null}

                                    {selected.logs.length || selected.errors.length ? (
                                        <>
                                            <button
                                                type="button"
                                                className={cn('mt-8 flex cursor-pointer items-center gap-1 text-[13px]/5 font-medium text-(--ds-text-secondary)', focusRing)}
                                                aria-expanded={showEvidence}
                                                onClick={() => setShowEvidence(!showEvidence)}
                                            >
                                                {trans('What it read')}
                                                <ChevronDown className={cn('size-3.5 transition-transform', showEvidence ? '' : '-rotate-90')} />
                                            </button>
                                            {showEvidence ? (
                                                <pre className="mt-3 max-h-80 overflow-auto rounded-xl bg-(--ds-hover) p-3 font-ui-mono text-[12px]/5 text-(--ds-text-secondary)">
                                                    {[
                                                        ...selected.logs,
                                                        ...(selected.errors.length && selected.logs.length ? ['', 'Elsewhere on the machine:'] : []),
                                                        ...selected.errors,
                                                    ].join('\n')}
                                                </pre>
                                            ) : null}
                                        </>
                                    ) : null}

                                    {selected.decidedBy && selected.decidedAt ? (
                                        <p className="mt-8 text-[12.5px]/5 text-(--ds-text-faint)">
                                            {(selected.state === 'declined'
                                                ? trans('Turned down by :name', {
                                                      name: selected.decidedBy,
                                                  })
                                                : trans('Approved by :name', {
                                                      name: selected.decidedBy,
                                                  })) +
                                                ' · ' +
                                                when(selected.decidedAt, longDate)}
                                        </p>
                                    ) : null}
                                </div>

                                {selected.state === 'needs_approval' && can.approve ? (
                                    <div className="flex flex-wrap items-center gap-3 border-t border-(--ds-border) bg-(--ds-surface,transparent) px-6 py-3.5 backdrop-blur sm:px-12">
                                        <button type="button" className={appButtonClasses('primary', 'md', focusRing)} disabled={deciding || !twoFactor} onClick={approve}>
                                            <Check className="size-4" />
                                            {selected.steps.length === 1
                                                ? trans('Approve and run it')
                                                : trans('Approve and run :count steps', {
                                                      count: String(selected.steps.length),
                                                  })}
                                        </button>
                                        <button type="button" className={appButtonClasses('secondary', 'md', focusRing)} disabled={deciding} onClick={decline}>
                                            {trans('Turn down')}
                                        </button>
                                        <span className={cn('text-[12.5px]/5', decideError || !twoFactor ? 'text-(--ds-red)' : 'text-(--ds-text-faint)')}>
                                            {decideError ??
                                                (twoFactor
                                                    ? trans('Runs as you, one step at a time. It stops if a step fails.')
                                                    : trans('Turn on two-factor authentication to approve fixes.'))}
                                        </span>
                                    </div>
                                ) : null}
                            </>
                        )}
                    </section>
                </div>

                <Dialog open={asking} onOpenChange={setAsking}>
                    <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-lg">
                        <form className="flex flex-col gap-4 p-5" onSubmit={submit}>
                            <div className="flex flex-col gap-1">
                                <DialogTitle className="text-base/6 font-semibold">{trans('Look into something')}</DialogTitle>
                                <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                                    {trans('The agent reads the last day of logs and the machine’s state, then explains what it finds. It can propose:')}
                                    <span className="mt-1 block text-(--ds-text-faint)">{allowed.join(' · ')}</span>
                                </DialogDescription>
                            </div>
                            <label className="flex flex-col gap-1.5 text-[12px]/5 font-medium text-(--ds-text-muted)">
                                {trans('Machine')}
                                <SelectMenu
                                    value={form.data.machine === '' ? null : Number(form.data.machine)}
                                    className={field}
                                    options={machineOptions}
                                    placeholder={trans('Choose a machine…')}
                                    required
                                    onValueChange={(value) => form.setData((data) => ({ ...data, machine: value ?? '', service: '' }))}
                                />
                                {form.errors.machine ? <span className="text-(--ds-red)">{form.errors.machine}</span> : null}
                            </label>
                            <label className="flex flex-col gap-1.5 text-[12px]/5 font-medium text-(--ds-text-muted)">
                                {trans('Service (optional)')}
                                <SelectMenu
                                    value={form.data.service}
                                    className={field}
                                    options={serviceOptions}
                                    disabled={!chosenMachine}
                                    onValueChange={(value) => form.setData('service', value)}
                                />
                                {form.errors.service ? <span className="text-(--ds-red)">{form.errors.service}</span> : null}
                            </label>
                            <label className="flex flex-col gap-1.5 text-[12px]/5 font-medium text-(--ds-text-muted)">
                                {trans('What’s wrong? (optional)')}
                                <textarea
                                    value={form.data.note}
                                    onChange={(e) => form.setData('note', e.target.value)}
                                    className="min-h-20 w-full rounded-md border border-(--ds-border) bg-transparent px-3 py-2 text-[13px]/5"
                                    placeholder={trans('The site has been slow since this morning.')}
                                    maxLength={1000}
                                />
                            </label>
                            {usedUp || limitError ? (
                                <p role="alert" className="rounded-lg border border-(--ds-amber)/30 bg-(--ds-amber)/8 px-3 py-2.5 text-[13px]/5 text-(--ds-text)">
                                    {limitError ?? usedUp}
                                    {outOfAllowance && !allowance.ownKey ? (
                                        <a href={mcpHref} className="mt-1 block text-(--ds-text-muted) underline underline-offset-2">
                                            {trans('Your own AI key gives you :count an hour.', { count: String(allowance.ownKeyLimit) })}
                                        </a>
                                    ) : null}
                                </p>
                            ) : null}
                            <div className="flex items-center justify-end gap-2 pt-1">
                                <span
                                    className="mr-auto flex items-center gap-2 text-[12px]/4 text-(--ds-text-faint)"
                                    title={allowance.ownKey ? trans('On your own AI key') : trans('On ServerOS’s AI')}
                                >
                                    <span className="h-1 w-14 overflow-hidden rounded-full bg-(--ds-border)" aria-hidden="true">
                                        <span
                                            className={cn('block h-full rounded-full', outOfAllowance ? 'bg-(--ds-amber)' : 'bg-(--ds-text-muted)')}
                                            style={{
                                                width: `${Math.min(100, (allowance.used / allowance.limit) * 100)}%`,
                                            }}
                                        />
                                    </span>
                                    {trans(':used of :limit this hour', {
                                        used: String(allowance.used),
                                        limit: String(allowance.limit),
                                    })}
                                </span>
                                <button type="button" className={appButtonClasses('secondary', 'md', focusRing)} onClick={() => setAsking(false)}>
                                    {trans('Cancel')}
                                </button>
                                <button type="submit" className={appButtonClasses('primary', 'md', focusRing)} disabled={form.processing || !form.data.machine || outOfAllowance}>
                                    {trans('Look into it')}
                                </button>
                            </div>
                        </form>
                    </DialogContent>
                </Dialog>
            </WorkspacePage>
        </>
    );
}
