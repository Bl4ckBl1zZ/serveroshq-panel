/** resources/js/components/agents/AgentComposer.vue */
import { ArrowUp, Check, ChevronDown, Clock, FileText, GitBranch, Lock, Moon, Plus, X } from 'lucide-react';
import { Fragment, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { Ref } from 'react';
import CodeIcon from '@/ui/components/icons/CodeIcon';
import ServersIcon from '@/ui/components/icons/ServersIcon';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import AiBrandIcon from '@/ui/components/workspace/AiBrandIcon';
import ToggleSwitch from '@/ui/components/workspace/ToggleSwitch';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { router, useForm, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import agentsRoutes from '@/ui/routes/workspace/agents';
import fixesRoutes from '@/ui/routes/workspace/fixes';
import BranchPicker from './BranchPicker';
import GitHubMark from './GitHubMark';
import MachineDialog from './MachineDialog';
import RepoPicker from './RepoPicker';
import type { Hosting, StartContext } from './agentTasks';

export type Box = {
    id: number;
    name: string;
    online: boolean;
    slots: number;
    running: number;
    containers: { key: string; name: string; agent: boolean }[];
};

export type AgentComposerHandle = { suggest: (text: string) => void };

// Quiet controls: the card's words carry it, not a row of boxes.
const chip =
    'inline-flex h-7 min-w-0 shrink-0 cursor-pointer items-center gap-1.5 rounded-[7px] px-2 text-[13px]/4 text-(--ds-text-muted) transition-colors hover:bg-(--ds-hover) hover:text-(--ds-text) focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring) disabled:cursor-default disabled:opacity-50';
const field = 'h-full min-w-0 flex-1 bg-transparent font-ui-mono text-[12.5px] text-(--ds-text) outline-none placeholder:font-ui placeholder:text-[13px] placeholder:text-(--ds-text-faint)';

const counts = [1, 2, 3, 5, 10, 20];

/** Where it starts (Vue's pickDefaultPlace, run once while setting up). */
function defaultPlace(boxes: Box[], context: StartContext | null | undefined, hosting: Hosting | null | undefined): { machine_id: number; service: string; hosted: boolean } {
    const withAgent = boxes.filter((box) => box.containers.some((c) => c.agent));
    // Started from something on a machine: work there when it can.
    const near = boxes.find((b) => b.id === context?.machineId && b.containers.some((c) => c.agent));
    const box = near ?? withAgent.find((b) => b.online) ?? withAgent[0];
    const container = box?.containers.find((c) => c.agent);
    if (box && container) return { machine_id: box.id, service: container.key, hosted: false };
    if (context?.machineId) return { machine_id: context.machineId, service: '', hosted: false };
    // No machine of their own with an agent container: ServerOS's,
    // which asks for agent time first if there's none.
    if (hosting) return { machine_id: 0, service: '', hosted: true };

    return { machine_id: 0, service: '', hosted: false };
}

export default function AgentComposer({
    boxes,
    twoFactor,
    planAllows,
    canManage,
    context,
    hosting,
    className,
    ref,
}: {
    boxes: Box[];
    twoFactor: boolean;
    planAllows: boolean;
    canManage: boolean;
    context?: StartContext | null;
    /** ServerOS's own machines, when the workspace can run agents there. */
    hosting?: Hosting | null;
    className?: string;
    ref?: Ref<AgentComposerHandle | null>;
}) {
    const page = usePage<{ workspace: { slug: string } }>();

    const [start] = useState(() => defaultPlace(boxes, context, hosting));
    const form = useForm({
        prompt: context?.prompt ?? '',
        title: '',
        machine_id: start.machine_id,
        service: start.service,
        agent: 'claude',
        model: '',
        repo: context?.repo ?? '',
        branch: context?.branch ?? '',
        pull_request: true,
        agents: 1,
        hosted: start.hosted,
        setup: '',
        check: '',
        allow_hosts: '',
        minutes: 20,
        context: context?.ref ?? '',
        when: 'now' as 'now' | 'tonight',
    });
    const data = form.data;

    // Code: an agent works on a repository in a container. Server: the server
    // agent looks at the machine itself and asks before it changes anything.
    const [mode, setModeState] = useState<'code' | 'server'>('code');
    const modes = [
        {
            id: 'code' as const,
            icon: CodeIcon,
            label: trans('Code'),
            note: trans('pull request back'),
            hint: trans('Work in a repository and open a pull request.'),
        },
        {
            id: 'server' as const,
            icon: ServersIcon,
            label: trans('Server'),
            note: trans('asks first'),
            hint: trans('The server agent reads the machine’s logs and services, and asks before it changes anything.'),
        },
    ];

    const textarea = useRef<HTMLTextAreaElement>(null);

    const chosenBox = boxes.find((box) => box.id === data.machine_id) ?? null;
    const chosenContainer = chosenBox?.containers.find((c) => c.key === data.service) ?? null;

    const [choosing, setChoosing] = useState(false);

    // The server agent needs only a machine: start with one that's online.
    function setMode(next: 'code' | 'server'): void {
        setModeState(next);
        if (next === 'server' && !chosenBox) {
            const box = boxes.find((b) => b.online) ?? boxes[0];
            if (box) form.setData('machine_id', box.id);
        }
    }

    const placeLabel = (() => {
        if (data.hosted && mode === 'code') return hosting?.label ?? 'ServerOS';
        if (!chosenBox) return null;
        if (mode === 'server') return chosenBox.name;

        return chosenContainer && !chosenContainer.agent ? `${chosenBox.name} · ${chosenContainer.name}` : chosenBox.name;
    })();

    function place(machineId: number, key: string): void {
        form.setData((d) => ({ ...d, hosted: false, machine_id: machineId, service: mode === 'code' ? key : d.service }));
    }

    function pickHosted(): void {
        form.setData((d) => ({ ...d, hosted: true, machine_id: 0, service: '' }));
    }

    function pickRepo(repo: string, defaultBranch: string | null): void {
        form.setData((d) => ({ ...d, branch: repo !== d.repo ? (defaultBranch ?? '') : d.branch, repo }));
    }

    const hasRepo = data.repo.trim() !== '';

    const agents = [
        {
            id: 'claude',
            name: 'Claude Code',
            brand: 'claude' as const,
            models: [
                { id: '', label: trans('Default model'), local: false },
                { id: 'opus', label: 'Opus', local: false },
                { id: 'sonnet', label: 'Sonnet', local: false },
                { id: 'haiku', label: 'Haiku', local: false },
            ],
        },
        {
            id: 'codex',
            name: 'Codex',
            brand: 'codex' as const,
            models: [
                { id: '', label: trans('Default model'), local: false },
                { id: 'gpt-5-codex', label: 'gpt-5-codex', local: false },
            ],
        },
        {
            id: 'opencode',
            name: 'OpenCode',
            brand: null,
            models: [
                { id: 'ollama/qwen3-coder:30b', label: 'Qwen3 Coder, on your machine', local: true },
                { id: 'ollama/gpt-oss:20b', label: 'gpt-oss 20b, on your machine', local: true },
                { id: 'anthropic/claude-sonnet-4-5', label: 'Claude Sonnet', local: false },
            ],
        },
    ];

    const chosenAgent = agents.find((a) => a.id === data.agent) ?? agents[0];
    const chosenModel = chosenAgent.models.find((m) => m.id === data.model) ?? null;
    const isPrivate = chosenModel?.local === true;

    function chooseAgent(id: string, model: string): void {
        form.setData((d) => ({ ...d, agent: id, model }));
    }

    const [options, setOptions] = useState(false);

    // How many start straight away, and how many wait for room on the machine.
    const fits = (() => {
        const box = chosenBox;
        if (!box || data.when === 'tonight') return null;
        const free = Math.max(0, box.slots - box.running);

        return {
            now: Math.min(free, data.agents),
            wait: Math.max(0, data.agents - free),
        };
    })();

    const problem = (() => {
        if (!canManage) return trans('Only people who manage machines start agents.');
        // ServerOS's machines need neither: they're paid for in agent time.
        if (!planAllows && !hosting) return trans('Agents aren’t included in this workspace’s plan.');
        if (!planAllows && !data.hosted && mode === 'code') return trans('Agents on your own machines aren’t included in this workspace’s plan. Choose ServerOS’s machines, or a plan in Billing.');
        if (!twoFactor && (mode === 'server' || !data.hosted)) return trans('Turn on two-factor authentication to run agents.');
        if (!boxes.length && !hosting) return trans('Connect a machine first: agents run on your own.');

        return null;
    })();

    // The server agent posts with the router, so form.processing doesn't cover it.
    const [sending, setSending] = useState(false);
    const sendingRef = useRef(false);

    const ready = problem === null && data.prompt.trim() !== '' && !form.processing && !sending && (mode === 'server' ? data.machine_id > 0 : data.hosted ? !hosting?.refusal : !!data.service);

    function submit(): void {
        if (!ready || sendingRef.current) return;
        if (mode === 'server') {
            // The server agent: Fixes reads the machine and proposes steps to approve.
            sendingRef.current = true;
            setSending(true);
            router.post(
                onWorkspace(fixesRoutes.store(page.props.workspace.slug)).url,
                { machine: data.machine_id, note: data.prompt.slice(0, 1000) },
                {
                    onError: (errors) => form.setError('prompt', Object.values(errors)[0] ?? trans('Couldn’t start the server agent.')),
                    onFinish: () => {
                        sendingRef.current = false;
                        setSending(false);
                    },
                },
            );

            return;
        }
        form.transform((d) => ({
            ...d,
            pull_request: d.repo.trim() !== '' && d.pull_request,
            context: d.context || null,
            hosted: d.hosted,
            machine_id: d.hosted ? null : d.machine_id,
            service: d.hosted ? null : d.service,
        }));
        form.post(onWorkspace(agentsRoutes.store(page.props.workspace.slug)).url, {
            preserveScroll: true,
        });
    }

    /** Pull requests can't be opened there: the same task, without them. */
    const resend = useRef(false);
    function sendWithoutPullRequests(): void {
        form.setData('pull_request', false);
        form.clearErrors('pull_request');
        resend.current = true;
    }
    useEffect(() => {
        if (!resend.current || data.pull_request) return;
        resend.current = false;
        submit();
    });

    function grow(): void {
        const el = textarea.current;
        if (!el) return;
        el.style.height = 'auto';
        el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
    }

    /** Starts the prompt off from a suggestion, ready to finish in your words. */
    const suggested = useRef<string | null>(null);
    useImperativeHandle(ref, () => ({
        suggest(text: string) {
            setModeState('code');
            form.setData('prompt', text);
            suggested.current = text;
        },
    }));
    useEffect(() => {
        const text = suggested.current;
        if (text === null) return;
        suggested.current = null;
        const el = textarea.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(text.length, text.length);
        grow();
    });

    const [contextOpen, setContextOpen] = useState(false);

    return (
        <form
            className={cn('agent-composer flex flex-col', className)}
            onSubmit={(e) => {
                e.preventDefault();
                submit();
            }}
        >
            {/* Code or Server: what the agent works on, as tabs over the sky. */}
            {/* Like the pricing section's Monthly / Yearly switch on the sky. */}
            <div
                className="mb-3 inline-flex items-center gap-0.5 self-start rounded-[10px] bg-[rgb(2_3_14/.35)] p-[3px] shadow-[inset_0_0_0_0.5px_rgb(255_255_255/.12)] backdrop-blur-md"
                role="group"
                aria-label={trans('What it works on')}
            >
                {modes.map((m) => {
                    const Icon = m.icon;

                    return (
                        <button
                            key={m.id}
                            type="button"
                            className="inline-flex h-[30px] cursor-pointer items-center gap-1.5 rounded-[7px] px-3.5 text-[14px] whitespace-nowrap text-white/75 transition-[color,background-color] duration-150 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/80 aria-pressed:bg-[linear-gradient(180deg,rgb(255_255_255/.09)_0%,rgb(255_255_255/.05)_49%,transparent_51%),linear-gradient(180deg,#3D5EF0_0%,#1621D1_100%)] aria-pressed:text-white aria-pressed:shadow-[inset_0_0.5px_0_rgb(255_255_255/.32),inset_0_0_0_0.5px_rgb(255_255_255/.1),0_1px_2px_rgb(2_3_14/.3)]"
                            aria-pressed={mode === m.id}
                            title={m.hint}
                            onClick={() => setMode(m.id)}
                        >
                            <Icon className={cn('size-[15px] shrink-0', mode === m.id ? 'text-white' : 'text-white/70')} />
                            {m.label}
                            <span className={cn('text-[12px]', mode === m.id ? 'text-white/80' : 'text-white/55')}>{m.note}</span>
                        </button>
                    );
                })}
            </div>

            <div className="overflow-hidden rounded-[14px] bg-(--ds-card) text-(--ds-text) shadow-[0_0_0_1px_rgb(2_3_14/0.08),0_24px_60px_-24px_rgb(2_3_14/0.65)] dark:shadow-[0_0_0_1px_rgb(255_255_255/0.08),0_24px_60px_-24px_rgb(0_0_0/0.8)]">
                {/* What the task starts from: a failed deploy, logs, a monitor. */}
                {context && data.context && mode === 'code' ? (
                    <div className="mx-3 mt-3 rounded-[8px] border border-(--ds-border) bg-(--ds-subtle)">
                        <div className="flex items-center gap-2.5 px-3 py-2">
                            <FileText className="size-4 shrink-0 text-(--ds-text-muted)" strokeWidth={1.75} />
                            <button type="button" className="flex min-w-0 flex-1 cursor-pointer flex-col text-left" aria-expanded={contextOpen} onClick={() => setContextOpen(!contextOpen)}>
                                <span className="truncate text-[13px]/5 font-medium">{context.label}</span>
                                <span className="text-[11.5px]/4 text-(--ds-text-muted)">
                                    {trans(':lines lines of evidence from your machines, handed to the agent', { lines: String(context.lines) })}
                                </span>
                            </button>
                            <button
                                type="button"
                                className="flex size-6 cursor-pointer items-center justify-center rounded-[6px] text-(--ds-text-faint) hover:bg-(--ds-hover) hover:text-(--ds-text)"
                                aria-label={trans('Remove')}
                                onClick={() => form.setData('context', '')}
                            >
                                <X className="size-3.5" strokeWidth={2} />
                            </button>
                        </div>
                        {contextOpen ? <pre className="max-h-48 overflow-auto border-t border-(--ds-divider) px-3 py-2 font-ui-mono text-[11px]/4.5 whitespace-pre-wrap text-(--ds-text-secondary)">{context.preview}</pre> : null}
                    </div>
                ) : null}

                <label htmlFor="agent-prompt" className="sr-only">
                    {trans('What should the agent do?')}
                </label>
                <textarea
                    id="agent-prompt"
                    ref={textarea}
                    value={data.prompt}
                    onChange={(e) => {
                        form.setData('prompt', e.target.value);
                        grow();
                    }}
                    rows={3}
                    maxLength={mode === 'server' ? 1000 : 4000}
                    className="block max-h-80 w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[14px]/6 text-(--ds-text) outline-none placeholder:text-(--ds-text-faint)"
                    placeholder={problem ?? (mode === 'server' ? trans('Describe a problem on the machine. The disk on web-1 keeps filling up…') : trans('Describe a task. The checkout shows the wrong total when a coupon is applied…'))}
                    disabled={!!problem}
                    onKeyDown={(e) => {
                        if (e.key !== 'Enter') return;
                        const exact = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
                        if (exact || e.metaKey) {
                            e.preventDefault();
                            submit();
                        }
                    }}
                />

                {options && mode === 'code' ? (
                    <div className="mx-4 mb-1 divide-y divide-(--ds-divider) border-t border-(--ds-divider) text-[13px]/5">
                        <label className="flex h-10 items-center gap-3">
                            <span className="w-24 shrink-0 text-(--ds-text-muted)">{trans('Setup')}</span>
                            <input value={data.setup} onChange={(e) => form.setData('setup', e.target.value)} className={field} placeholder={trans('npm ci, runs before it starts')} spellCheck={false} />
                        </label>
                        <label className="flex h-10 items-center gap-3">
                            <span className="w-24 shrink-0 text-(--ds-text-muted)">{trans('Check')}</span>
                            <input value={data.check} onChange={(e) => form.setData('check', e.target.value)} className={field} placeholder={trans('npm test, must pass before it hands back')} spellCheck={false} />
                        </label>
                        <label className="flex h-10 items-center gap-3">
                            <span className="w-24 shrink-0 text-(--ds-text-muted)">{trans('Also allow')}</span>
                            <input
                                value={data.allow_hosts}
                                onChange={(e) => form.setData('allow_hosts', e.target.value)}
                                className={field}
                                placeholder={trans('More hosts it may reach, like api.example.com')}
                                spellCheck={false}
                            />
                        </label>
                        <div className="flex h-10 items-center gap-3">
                            <span className="w-24 shrink-0 text-(--ds-text-muted)">{trans('Time limit')}</span>
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <button type="button" className={cn(chip, '-ml-2 text-(--ds-text)')}>
                                        {trans(':count min', {
                                            count: String(data.minutes),
                                        })}
                                        <ChevronDown className="size-3 text-(--ds-text-faint)" strokeWidth={2} />
                                    </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent className="ds-modal min-w-32 font-ui" align="start">
                                    {[5, 10, 20, 30, 45, 60].map((m) => (
                                        <DropdownMenuItem key={m} onSelect={() => form.setData('minutes', m)}>
                                            {trans(':count min', { count: String(m) })}
                                            {data.minutes === m ? <Check className="ml-auto size-3.5" /> : null}
                                        </DropdownMenuItem>
                                    ))}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </div>
                        {hasRepo ? (
                            <div className="flex h-10 items-center gap-3">
                                <span className="w-24 shrink-0 text-(--ds-text-muted)">{trans('Pull request')}</span>
                                <span className="min-w-0 flex-1 truncate text-(--ds-text-faint)">{trans('ServerOS opens it; the agent never sees the token.')}</span>
                                <ToggleSwitch value={data.pull_request} onValueChange={(v) => form.setData('pull_request', v)} label={trans('Open a pull request')} />
                            </div>
                        ) : null}
                    </div>
                ) : null}

                {form.errors.prompt || form.errors.repo || form.errors.model ? (
                    <p className="px-4 pb-1 text-[12px]/4 text-(--ds-red)">{form.errors.prompt ?? form.errors.repo ?? form.errors.model}</p>
                ) : form.errors.pull_request ? (
                    <div className="mx-4 mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[9px] bg-(--ds-subtle) px-3 py-2.5 text-[12.5px]/5 text-(--ds-text-secondary) shadow-[inset_0_0_0_1px_var(--ds-border)]">
                        <span className="min-w-0 flex-1 basis-64">{form.errors.pull_request}</span>
                        <button type="button" className={appButtonClasses('secondary', 'sm')} disabled={form.processing} onClick={sendWithoutPullRequests}>
                            {trans('Send without pull requests')}
                        </button>
                    </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-0.5 px-2 pt-1 pb-2">
                    {mode === 'code' ? (
                        <>
                            <button
                                type="button"
                                className={cn(chip, 'w-7 justify-center px-0')}
                                aria-expanded={options}
                                aria-label={trans('Setup, check and time limit')}
                                title={trans('Setup, check and time limit')}
                                onClick={() => setOptions(!options)}
                            >
                                <Plus className={cn('size-4 transition-transform', options && 'rotate-45')} strokeWidth={1.75} />
                            </button>

                            <RepoPicker
                                repo={data.repo}
                                onPick={pickRepo}
                                trigger={
                                    <button type="button" className={cn(chip, 'max-w-56')}>
                                        <GitHubMark className="size-3.5 shrink-0" />
                                        <span className={cn('truncate', hasRepo && 'text-(--ds-text)')}>{hasRepo ? data.repo : trans('Repository')}</span>
                                    </button>
                                }
                            />
                            {hasRepo ? (
                                <BranchPicker
                                    repo={data.repo}
                                    branch={data.branch || 'main'}
                                    onPick={(b) => form.setData('branch', b)}
                                    trigger={
                                        <button type="button" className={cn(chip, 'max-w-40 max-sm:hidden')}>
                                            <GitBranch className="size-3.5 shrink-0" strokeWidth={1.75} />
                                            <span className="truncate">{data.branch || 'main'}</span>
                                        </button>
                                    }
                                />
                            ) : null}
                        </>
                    ) : null}

                    <button type="button" className={cn(chip, 'max-w-60')} disabled={!boxes.length && !hosting} onClick={() => setChoosing(true)}>
                        <ServersIcon className="size-3.5 shrink-0" />
                        <span className={cn('truncate', placeLabel && 'text-(--ds-text)')}>{placeLabel ?? trans('Machine')}</span>
                        {chosenBox && !chosenBox.online ? <span className="size-1.5 shrink-0 rounded-full bg-(--ds-amber)" title={trans('Offline')} /> : null}
                    </button>
                    <MachineDialog
                        open={choosing}
                        onOpenChange={setChoosing}
                        boxes={boxes}
                        machineId={data.machine_id}
                        service={data.service}
                        canDeploy={canManage}
                        machineOnly={mode === 'server'}
                        hosting={mode === 'code' ? (hosting ?? null) : null}
                        hosted={data.hosted}
                        ownLocked={!planAllows}
                        onPick={place}
                        onPickHosted={pickHosted}
                    />

                    <span className="grow" />

                    {mode === 'code' ? (
                        <>
                            {isPrivate ? (
                                <span className="inline-flex items-center gap-1 px-1.5 text-[12px]/4 text-(--ds-green)" title={trans('The model runs on your machine. Your code and the prompt never leave it.')}>
                                    <Lock className="size-3" strokeWidth={2} />
                                    {trans('Private')}
                                </span>
                            ) : null}

                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <button type="button" className={chip}>
                                        {chosenAgent.brand ? <AiBrandIcon brand={chosenAgent.brand} className="size-3.5 shrink-0" /> : null}
                                        <span className="text-(--ds-text)">{data.model && chosenModel ? chosenModel.label : chosenAgent.name}</span>
                                    </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent className="ds-modal min-w-64 font-ui" align="end">
                                    {agents.map((a, i) => (
                                        <Fragment key={a.id}>
                                            {i > 0 ? <DropdownMenuSeparator /> : null}
                                            <DropdownMenuLabel className="flex items-center gap-1.5 text-[11.5px]/4 font-medium text-(--ds-text-muted)">
                                                {a.brand ? <AiBrandIcon brand={a.brand} className="size-3" /> : null}
                                                {a.name}
                                            </DropdownMenuLabel>
                                            {a.models.map((m) => (
                                                <DropdownMenuItem key={m.id} onSelect={() => chooseAgent(a.id, m.id)}>
                                                    {m.label}
                                                    {m.local ? <Lock className="size-3 text-(--ds-green)" strokeWidth={2} /> : null}
                                                    {data.agent === a.id && data.model === m.id ? <Check className="ml-auto size-3.5" /> : null}
                                                </DropdownMenuItem>
                                            ))}
                                        </Fragment>
                                    ))}
                                </DropdownMenuContent>
                            </DropdownMenu>

                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <button type="button" className={chip} title={trans('How many agents')}>
                                        <span className="text-(--ds-text) tabular-nums">×{data.agents}</span>
                                    </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent className="ds-modal min-w-56 font-ui" align="end">
                                    <DropdownMenuLabel className="text-[11.5px]/4 font-normal text-(--ds-text-muted)">{trans('More agents try it side by side, each on its own branch. Keep the best.')}</DropdownMenuLabel>
                                    {counts.map((n) => (
                                        <DropdownMenuItem key={n} onSelect={() => form.setData('agents', n)}>
                                            {n === 1
                                                ? trans('1 agent')
                                                : trans(':count agents', {
                                                      count: String(n),
                                                  })}
                                            {data.agents === n ? <Check className="ml-auto size-3.5" /> : null}
                                        </DropdownMenuItem>
                                    ))}
                                </DropdownMenuContent>
                            </DropdownMenu>

                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <button type="button" className={chip} title={trans('When it starts')}>
                                        {data.when === 'tonight' ? <Moon className="size-3.5 text-(--ds-text)" strokeWidth={1.75} /> : <Clock className="size-3.5" strokeWidth={1.75} />}
                                    </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent className="ds-modal w-72 font-ui" align="end">
                                    <DropdownMenuItem onSelect={() => form.setData('when', 'now')}>
                                        <span className="flex flex-col">
                                            <span>{trans('Now')}</span>
                                            <span className="text-[11.5px]/4 text-(--ds-text-muted)">{trans('As many as fit start now; the rest wait for room.')}</span>
                                        </span>
                                        {data.when === 'now' ? <Check className="ml-auto size-3.5" /> : null}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem onSelect={() => form.setData('when', 'tonight')}>
                                        <span className="flex flex-col">
                                            <span>{trans('Tonight')}</span>
                                            <span className="text-[11.5px]/4 text-(--ds-text-muted)">{trans('After 1am, once the machine is quiet. The pull requests are there in the morning.')}</span>
                                        </span>
                                        {data.when === 'tonight' ? <Check className="ml-auto size-3.5" /> : null}
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </>
                    ) : null}

                    <button
                        type="submit"
                        className={cn(
                            'ml-1 flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-[background-color,color,scale] duration-150 active:scale-95 disabled:cursor-default motion-reduce:active:scale-100',
                            ready ? 'bg-(--ds-primary-bg) text-(--ds-primary-text) hover:bg-(--ds-primary-bg-hover)' : 'bg-(--ds-hover) text-(--ds-text-faint)',
                        )}
                        disabled={!ready}
                        aria-label={
                            mode === 'server'
                                ? trans('Ask the server agent')
                                : data.agents > 1
                                  ? trans('Start :count agents', {
                                        count: String(data.agents),
                                    })
                                  : trans('Start the agent')
                        }
                    >
                        <ArrowUp className="size-4" strokeWidth={2.25} />
                    </button>
                </div>
            </div>

            {mode === 'server' ? (
                <p className="mt-2.5 px-1 text-[12.5px]/5 text-white/90 [text-shadow:0_1px_2px_rgb(2_3_14/0.45)]">{trans('It asks before it changes anything.')}</p>
            ) : data.hosted && hosting ? (
                <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[12.5px]/5 text-white/90 [text-shadow:0_1px_2px_rgb(2_3_14/0.45)]">
                    {hosting.refusal ? (
                        <>
                            {hosting.hasTime ? hosting.refusal : trans('Runs on ServerOS’s machines, so there’s no server to set up. :price to start.', { price: hosting.price ?? '' })}
                            {!hosting.hasTime ? (
                                <button type="button" className="cursor-pointer font-medium text-white underline decoration-white/40 underline-offset-4 hover:decoration-white" onClick={() => setChoosing(true)}>
                                    {trans('Buy agent time')}
                                </button>
                            ) : null}
                        </>
                    ) : (
                        <>
                            {hosting.error ? <span>{hosting.error}</span> : null}
                            {hosting.ready
                                ? trans(':balance of agent time remaining.', {
                                      balance: hosting.balance ?? '',
                                  })
                                : trans(':balance of agent time remaining. Cloud agents may take a few minutes to start.', { balance: hosting.balance ?? '' })}
                        </>
                    )}
                </p>
            ) : fits && fits.wait > 0 ? (
                <p className="mt-2.5 px-1 text-[12.5px]/5 text-white/90 [text-shadow:0_1px_2px_rgb(2_3_14/0.45)]">
                    {fits.now
                        ? trans(':now start now, :wait wait for room', {
                              now: String(fits.now),
                              wait: String(fits.wait),
                          })
                        : trans('They wait for room on :machine', {
                              machine: chosenBox?.name ?? '',
                          })}
                </p>
            ) : null}
            {mode === 'code' && hosting && !data.hosted && !hosting.hasTime ? (
                <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 px-1 text-[12.5px]/5 text-white/85 [text-shadow:0_1px_2px_rgb(2_3_14/0.45)]">
                    <span className="rounded-full bg-white/15 px-1.5 py-px text-[10.5px]/4 font-medium tracking-wide text-white uppercase [text-shadow:none]">{trans('New')}</span>
                    {trans('Run agents on ServerOS’s machines instead, with nothing to set up. :price.', { price: hosting.price ?? '' })}
                    <button type="button" className="cursor-pointer font-medium text-white underline decoration-white/40 underline-offset-4 hover:decoration-white" onClick={() => setChoosing(true)}>
                        {trans('See how')}
                    </button>
                </p>
            ) : null}
        </form>
    );
}
