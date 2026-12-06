import { ArrowLeft, Check, Plus } from 'lucide-react';
import { Fragment, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { ComponentType, ReactNode, Ref } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import ExtensionSlot from '@/ui/components/ExtensionSlot';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import TagPicker from '@/ui/components/tags/TagPicker';
import type { Tag } from '@/ui/components/tags/tags';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import ToggleSwitch from '@/ui/components/workspace/ToggleSwitch';
import UpgradeDialog from '@/ui/components/workspace/UpgradeDialog';
import { useUpgradeLink } from '@/ui/composables/useUpgradeLink';
import { packageModules } from '@/ui/extensions';
import { errorMessage, failIfBad } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { policyBaseline, policySettings } from '@/ui/lib/machinePolicies';
import type { MachinePolicy } from '@/ui/lib/machinePolicies';
import type { LockedPlan } from '@/ui/lib/planLocks';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import workspaceRoutes from '@/ui/routes/workspace';
import integrationRoutes from '@/ui/routes/workspace/integrations';
import machinesRoutes from '@/ui/routes/workspace/machines';
import { options as connectOptions, status as connectStatus } from '@/ui/routes/workspace/machines/connect';
import settingsRoutes from '@/ui/routes/workspace/settings';
import policyRoutes from '@/ui/routes/workspace/settings/machine-policies';
import type { Workspace, WorkspaceAccess } from '@/ui/types';

/** vendor/serveroshq/*\/resources/js/slots/workspace/ConnectMachine/**\/*.vue in the Vue app. */
const slotParts = packageModules<ComponentType<Record<string, unknown>>>('slots');

export type ConnectMachineButtonHandle = { connect: () => Promise<void> };

type Method = 'command' | 'ssh' | 'provider';
type State = 'waiting' | 'expired' | 'enrolled' | 'connected' | 'discovered';
type Options = {
    defaultPolicyId: number;
    policies: MachinePolicy[];
    tags: Tag[];
    clouds?: {
        id: number;
        provider: string;
        name: string;
        label: string;
        canCreate: boolean;
    }[];
};
type NewPolicy = {
    name: string;
    discovery: boolean;
    logs: boolean;
    security_watch: boolean;
};
type Token = { text: string; tone: 'plain' | 'string' | 'flag' };

const fieldClass =
    'h-8 w-full rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 font-ui text-[13px]/5 text-fg-primary shadow-field outline-none placeholder:text-fg-faint focus:border-edge-checkbox-hover';

/** Date.now() for the countdown; only handlers and timers call it. */
function clockNow(): number {
    return Date.now();
}

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

function shorten(value: string, full: boolean): string {
    const inner = value.replace(/^'|'$/g, '');
    if (full || inner.length <= 24) return value;

    return `'${inner.slice(0, 12)}…${inner.slice(-7)}'`;
}

function commandLines(command: string, full: boolean): Token[][] {
    const words = command.match(/'[^']*'|"[^"]*"|\S+/g) ?? [];
    const out: Token[][] = [[]];
    let split = false;

    for (const word of words) {
        if (split && word.startsWith('--')) out.push([{ text: '  ', tone: 'plain' }]);
        const line = out[out.length - 1];
        const option = word.match(/^(--?[\w-]+=)(.+)$/);
        if (option) {
            line.push({ text: option[1], tone: 'flag' }, { text: option[1] === '--token=' ? shorten(option[2], full) : option[2], tone: 'string' });
        } else {
            line.push({ text: word, tone: /^['"]/.test(word) ? 'string' : 'plain' });
        }
        if (word === '--') split = true;
    }

    return out;
}

/**
 * Vue's inheritAttrs: false + v-bind="$attrs" on the button: className and
 * other attributes go to the DashButton, not the dialog.
 */
export default function ConnectMachineButton({
    size = 'md',
    children,
    className,
    ref,
}: {
    size?: 'md' | 'sm' | 'xs';
    children?: ReactNode;
    className?: string;
    ref?: Ref<ConnectMachineButtonHandle>;
}) {
    const page = usePage<{
        workspace: Workspace;
        workspaceAccess: WorkspaceAccess | null;
        appUrl: string;
    }>();
    const slug = page.props.workspace.slug;
    const billing = page.props.workspace.billing;
    const upgrade = useUpgradeLink();
    const buttonSize = size === 'md' ? 'md' : 'sm';
    const canManage = page.props.workspaceAccess?.permissions.includes('manage-machines') ?? false;
    const upgradeLabel = billing.canAddMachine || billing.selfHosted ? null : billing.planLabel === null ? trans('Choose a plan') : trans('Upgrade to connect more');

    const nextPlan: LockedPlan | null = billing.onTrial ? null : billing.plan === 'starter' ? 'pro' : billing.plan === 'pro' ? 'business' : null;
    const [upgrading, setUpgrading] = useState(false);

    const [open, setOpenState] = useState(false);
    const [method, setMethod] = useState<Method>('command');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState('');
    const [command, setCommand] = useState('');
    const [expiresAt, setExpiresAt] = useState<number | null>(null);
    const [state, setState] = useState<State>('waiting');
    const [full, setFull] = useState(false);
    const [now, setNow] = useState(0);

    const [options, setOptionsState] = useState<Options | null>(null);
    const [optionsError, setOptionsError] = useState('');
    const [policyId, setPolicyIdState] = useState<number | null>(null);
    const [tagNames, setTagNamesState] = useState<string[]>([]);

    const [view, setView] = useState<'pick' | 'policy'>('pick');
    const [saving, setSaving] = useState(false);
    const [formError, setFormError] = useState('');
    const [newPolicy, setNewPolicy] = useState<NewPolicy>({
        name: '',
        discovery: true,
        logs: true,
        security_watch: true,
    });

    // What the timers and requests read: the latest values, set together with the state.
    const live = useRef({
        open: false,
        enrolmentId: null as number | null,
        madeHere: false,
        options: null as Options | null,
        policyId: null as number | null,
        tagNames: [] as string[],
    });
    const timer = useRef<ReturnType<typeof setInterval> | null>(null);
    const commandSeq = useRef(0);
    const clock = useRef<ReturnType<typeof setInterval> | null>(null);
    const tagsChanged = useRef<ReturnType<typeof setTimeout> | null>(null);

    function setOptions(value: Options | null): void {
        live.current.options = value;
        setOptionsState(value);
    }

    function setPolicyId(value: number | null): void {
        live.current.policyId = value;
        setPolicyIdState(value);
    }

    const methods: { value: Method; label: string; icon: FilledIconName }[] = [
        { value: 'command', label: trans('One command'), icon: 'terminal-fill' },
        { value: 'ssh', label: trans('Over SSH'), icon: 'key-fill' },
        { value: 'provider', label: trans('From a provider'), icon: 'globe-fill' },
    ];

    const chosenPolicy = options?.policies.find((p) => p.id === policyId) ?? null;

    const sends = (() => {
        const policy = chosenPolicy;
        if (!policy) return '';
        const parts = [trans('Health')];
        if (policy.discovery) parts.push(trans('services'), trans('ports'));
        if (policy.logs) parts.push(trans('logs'));

        return parts.join(', ');
    })();

    const countdown = (() => {
        if (expiresAt === null) return null;
        const left = Math.max(0, Math.floor((expiresAt - now) / 1000));

        return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    })();

    const lines = commandLines(command, full);

    async function loadOptions(force = false): Promise<void> {
        if (live.current.options && !force) return;
        setOptionsError('');
        try {
            const response = await failIfBad(
                await fetch(onWorkspace(connectOptions(slug)).url, {
                    credentials: 'same-origin',
                    headers: { Accept: 'application/json' },
                    cache: 'no-store',
                }),
            );
            const fresh = (await response.json()) as Options;
            setOptions(fresh);
            if (live.current.policyId === null) setPolicyId(fresh.defaultPolicyId);
        } catch (cause) {
            setOptionsError(errorMessage(cause));
        }
    }

    function stopPolling(): void {
        if (timer.current) clearInterval(timer.current);
        timer.current = null;
    }

    async function poll(): Promise<void> {
        if (!live.current.open || live.current.enrolmentId === null) return;
        try {
            const response = await fetch(
                onWorkspace(
                    connectStatus({
                        workspace: slug,
                        enrolment: live.current.enrolmentId,
                    }),
                ).url,
                {
                    credentials: 'same-origin',
                    headers: { Accept: 'application/json' },
                    cache: 'no-store',
                },
            );
            if (!response.ok) return;
            const result = await response.json();
            setState(result.state);
            if (result.state === 'expired') stopPolling();
            if (['enrolled', 'connected', 'discovered'].includes(result.state)) {
                stopPolling();
                setOpen(false);
                toast.success(
                    trans(':name is connecting. Follow its setup in Machines.', {
                        name: result.machineName ?? trans('Your machine'),
                    }),
                );
                router.reload({ only: ['machines', 'workspace', 'stats'] });
            }
        } catch {}
    }

    async function makeCommand(): Promise<void> {
        const seq = ++commandSeq.current;
        setLoading(true);
        setError('');
        setState('waiting');
        setFull(false);
        stopPolling();
        const { madeHere, policyId: picked, options: known, tagNames: tags } = live.current;
        const inherited = known?.defaultPolicyId ?? null;
        try {
            const response = await fetch(onWorkspace(machinesRoutes.connect(slug)).url, {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-TOKEN': csrf(),
                },
                body: JSON.stringify({
                    replace: madeHere,
                    policy: picked !== null && picked !== inherited ? picked : null,
                    tags,
                }),
            });
            await failIfBad(response);
            const result = await response.json();
            // A newer request, a close or an unmount superseded this one.
            if (seq !== commandSeq.current || !live.current.open) return;
            setCommand(result.command);
            live.current.enrolmentId = result.enrolmentId;
            setExpiresAt(result.expiresAt ? Date.parse(result.expiresAt) : null);
            live.current.madeHere = true;
            stopPolling();
            timer.current = setInterval(poll, 4000);
        } catch (cause) {
            if (seq !== commandSeq.current) return;
            setError(errorMessage(cause, trans('Could not create an install command.')));
        } finally {
            if (seq === commandSeq.current) setLoading(false);
        }
    }

    /** Vue's watch(open): opening loads the options and starts the clock; closing resets the dialog. */
    function setOpen(value: boolean): void {
        if (live.current.open === value) return;
        live.current.open = value;
        setOpenState(value);

        if (value) {
            void loadOptions();
            setNow(clockNow());
            clock.current = setInterval(() => setNow(clockNow()), 1000);

            return;
        }
        commandSeq.current++;
        setLoading(false);
        stopPolling();
        if (clock.current) clearInterval(clock.current);
        clock.current = null;
        setCommand('');
        setExpiresAt(null);
        live.current.enrolmentId = null;
        setMethod('command');
        setView('pick');
        live.current.madeHere = false;
        if (tagsChanged.current) clearTimeout(tagsChanged.current);
        tagsChanged.current = null;
        live.current.tagNames = [];
        setTagNamesState([]);
        setPolicyId(live.current.options?.defaultPolicyId ?? null);
    }

    function createCommand(): Promise<void> {
        setOpen(true);

        return makeCommand();
    }

    async function copyCommand(): Promise<void> {
        try {
            await navigator.clipboard.writeText(command);
            toast.success(trans('Install command copied'));
        } catch {
            setFull(true);
            toast.error(trans('Could not copy. Select the command and copy it manually.'));
        }
    }

    function pickPolicy(id: number): void {
        if (id === live.current.policyId) return;
        setPolicyId(id);
        void makeCommand();
    }

    /** Vue's watch(tagNames): a change remakes the command, after a pause. */
    function setTagNames(names: string[]): void {
        live.current.tagNames = names;
        setTagNamesState(names);
        if (tagsChanged.current) clearTimeout(tagsChanged.current);
        if (!live.current.open || !live.current.madeHere) return;
        tagsChanged.current = setTimeout(() => void makeCommand(), 500);
    }

    function startPolicy(): void {
        const base = chosenPolicy ?? policyBaseline;
        setNewPolicy({
            name: '',
            discovery: base.discovery,
            logs: base.logs,
            security_watch: base.security_watch,
        });
        setFormError('');
        setView('policy');
    }

    async function create(url: string, body: Record<string, unknown>, pick: (fresh: Options, name: string) => void): Promise<void> {
        setSaving(true);
        setFormError('');
        try {
            await failIfBad(
                await fetch(url, {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                        Accept: 'application/json',
                        'Content-Type': 'application/json',
                        'X-CSRF-TOKEN': csrf(),
                    },
                    body: JSON.stringify(body),
                }),
            );
            await loadOptions(true);
            if (live.current.options) pick(live.current.options, String(body.name).trim());
            setView('pick');
            void makeCommand();
        } catch (cause) {
            setFormError(errorMessage(cause));
        } finally {
            setSaving(false);
        }
    }

    function savePolicy(): Promise<void> {
        const { name, ...picks } = newPolicy;

        return create(
            onWorkspace(policyRoutes.store(slug)).url,
            {
                ...policySettings(chosenPolicy ?? policyBaseline),
                ...picks,
                name,
                applies_to: [],
            },
            (fresh, created) => {
                setPolicyId(fresh.policies.find((p) => p.name === created)?.id ?? live.current.policyId);
            },
        );
    }

    const policiesUrl = onWorkspace(settingsRoutes.machinePolicies(slug)).url;

    useWatch(countdown, (value) => {
        if (value === '0:00' && state === 'waiting') {
            setState('expired');
            stopPolling();
        }
    });

    useEffect(
        () => () => {
            commandSeq.current++;
            live.current.open = false;
            if (timer.current) clearInterval(timer.current);
            if (tagsChanged.current) clearTimeout(tagsChanged.current);
            if (clock.current) clearInterval(clock.current);
        },
        [],
    );

    useImperativeHandle(ref, () => ({ connect: createCommand }));

    const label = children ?? trans('Connect machine');

    const policyRows = [
        ['discovery', trans('Services and ports'), trans('What runs, whether it’s up, and the ports it listens on')],
        ['logs', trans('Logs'), trans('Service logs, as they are')],
        ['security_watch', trans('Security checks'), trans('SSH settings, failed sign-ins and whether security updates are on')],
    ] as const;

    return (
        <>
            {upgradeLabel && canManage && nextPlan ? (
                <>
                    <DashButton className={className} variant="primary" size={buttonSize} icon="lock-fill" title={upgradeLabel} onClick={() => setUpgrading(true)}>
                        {label}
                    </DashButton>
                    <UpgradeDialog open={upgrading} onOpenChange={setUpgrading} feature="More machines" plan={nextPlan} />
                </>
            ) : upgradeLabel && canManage && upgrade ? (
                <DashButton className={className} size={buttonSize} icon="open-fill" href={upgrade.href} label={upgradeLabel} />
            ) : canManage && !upgradeLabel ? (
                <DashButton className={className} variant="primary" size={buttonSize} icon={Plus} onClick={() => void createCommand()}>
                    {label}
                </DashButton>
            ) : null}

            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent
                    showCloseButton={false}
                    className="workspace-panel flex max-h-[calc(100svh-2rem)] flex-col gap-0 overflow-hidden rounded-[12px] border-[0.5px] border-[#dcdcdc] bg-[#fbfbfb] p-0 font-ui text-fg-primary shadow-[0_24px_48px_-12px_rgb(0_0_0/0.55),0_1px_2px_0_rgb(0_0_0/0.5)] sm:max-w-[600px] dark:border-[#2c2c2c] dark:bg-[#161616]"
                >
                    <header className="flex shrink-0 items-center gap-3.5 border-b-[0.5px] border-edge-row py-[18px] pr-[18px] pl-5">
                        <span
                            className="flex size-[38px] shrink-0 items-center justify-center rounded-[7px] bg-[#efefef] text-fg-secondary shadow-[0_3px_6px_-2px_rgb(0_0_0/0.35),0_1px_1.5px_0_rgb(0_0_0/0.55),inset_0_1px_0_0_rgb(255_255_255/0.06)] dark:bg-[#222]"
                            aria-hidden="true"
                        >
                            <FilledIcon name="machines-fill" size={18} />
                        </span>
                        <span className="flex min-w-0 flex-1 flex-col gap-px">
                            <DialogTitle className="text-[15px]/[22px] font-medium text-fg-primary">{trans('Connect a machine')}</DialogTitle>
                            <DialogDescription className="text-[13px]/[19px] text-fg-tertiary">{trans('Any Linux server you manage, from any provider.')}</DialogDescription>
                        </span>
                        <DialogClose
                            className="cursor-pointer rounded-[5px] border-[0.5px] border-[#d4d4d4] bg-[#f4f4f4] px-[7px] py-0.5 font-ui-mono text-[11px]/4 text-fg-tertiary shadow-[0_1px_1.5px_0_rgb(0_0_0/0.5),inset_0_1px_0_0_rgb(255_255_255/0.05)] hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring) dark:border-[#333] dark:bg-[#1f1f1f]"
                            aria-label={trans('Close')}
                        >
                            Esc
                        </DialogClose>
                    </header>

                    <div className="min-h-0 flex-1 overflow-y-auto">
                        <div className="px-5 pt-4">
                            <div
                                className="flex gap-0.5 rounded-[8px] border-[0.5px] border-edge-row bg-[#ececec] p-0.5 shadow-[inset_0_1px_2px_0_rgb(0_0_0/0.15)] dark:bg-[#101010] dark:shadow-[inset_0_1px_2px_0_rgb(0_0_0/0.5)]"
                                role="tablist"
                                aria-label={trans('How to connect')}
                            >
                                {methods.map((item) => (
                                    <button
                                        key={item.value}
                                        type="button"
                                        role="tab"
                                        aria-selected={method === item.value}
                                        className={cn(
                                            'flex h-[30px] min-w-0 flex-1 cursor-pointer items-center justify-center gap-[7px] rounded-[6px] px-3 text-[12.5px]/[18px] font-medium whitespace-nowrap focus-visible:outline-2 focus-visible:outline-(--ds-ring)',
                                            method === item.value
                                                ? 'border-[0.5px] border-[#d4d4d4] bg-white text-fg-primary shadow-[0_1px_2px_0_rgb(0_0_0/0.5)] dark:border-[#404040] dark:bg-[#2b2b2b]'
                                                : 'text-fg-muted hover:text-fg-secondary',
                                        )}
                                        onClick={() => setMethod(item.value)}
                                    >
                                        <FilledIcon name={item.icon} size={14} />
                                        <span className="truncate">{item.label}</span>
                                    </button>
                                ))}
                            </div>
                        </div>

                        {method === 'provider' && options?.clouds?.length ? (
                            <div className="flex flex-col gap-3 p-5">
                                <p className="text-[13px]/[19px] text-fg-tertiary">{trans('Make a server that joins on its own, or import one you have.')}</p>
                                <div className="flex flex-col rounded-[10px] border-[0.5px] border-edge-card bg-surface-card">
                                    {options.clouds.map((cloud) => (
                                        <div key={cloud.id} className="flex items-center gap-2.5 border-t-[0.5px] border-edge px-3 py-2.5 first:border-t-0">
                                            <BrandLogo name={cloud.provider} />
                                            <span className="flex min-w-0 flex-1 flex-col">
                                                <span className="truncate text-[13px]/5 font-medium text-fg-primary">{cloud.label}</span>
                                                <span className="text-[12px]/4 text-fg-muted">{cloud.name}</span>
                                            </span>
                                            <DashButton
                                                size="sm"
                                                label={trans('Import')}
                                                href={
                                                    onWorkspace(
                                                        integrationRoutes.show({
                                                            workspace: slug,
                                                            integration: cloud.id,
                                                        }),
                                                    ).url
                                                }
                                            />
                                            {cloud.canCreate ? (
                                                <DashButton
                                                    size="sm"
                                                    variant="primary"
                                                    icon={Plus}
                                                    label={trans('New server')}
                                                    href={
                                                        onWorkspace(
                                                            integrationRoutes.show(
                                                                {
                                                                    workspace: slug,
                                                                    integration: cloud.id,
                                                                },
                                                                { query: { new: 1 } },
                                                            ),
                                                        ).url
                                                    }
                                                />
                                            ) : null}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        ) : method !== 'command' ? (
                            <div className="flex flex-col items-start gap-3 p-5">
                                <p className="text-[13.5px]/[22px] font-medium text-fg-primary">{method === 'ssh' ? trans('Over SSH is coming') : trans('Connect a cloud account first')}</p>
                                <p className="text-[13px]/[19px] text-fg-tertiary">
                                    {method === 'ssh'
                                        ? trans(
                                              'Soon you can give ServerOS an address, a user and a key, and it installs the daemon for you. For now, run the one command on the server.',
                                          )
                                        : trans('Connect Hetzner Cloud in Integrations, then make servers that join on their own, or import the ones you have.')}
                                </p>
                                <div className="flex flex-wrap gap-2">
                                    {method === 'provider' ? (
                                        <DashButton size="sm" variant="primary" icon="plug" label={trans('Open Integrations')} href={onWorkspace(workspaceRoutes.integrations(slug)).url} />
                                    ) : null}
                                    <DashButton size="sm" icon="terminal-fill" label={trans('Use one command')} onClick={() => setMethod('command')} />
                                </div>
                            </div>
                        ) : view === 'policy' ? (
                            <form
                                className="flex flex-col gap-4 p-5"
                                onSubmit={(event) => {
                                    event.preventDefault();
                                    void savePolicy();
                                }}
                            >
                                <button
                                    type="button"
                                    className="flex w-fit cursor-pointer items-center gap-1.5 rounded-sm text-[13px]/5 text-fg-muted hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                    onClick={() => setView('pick')}
                                >
                                    <ArrowLeft className="size-3.5" strokeWidth={1.75} />
                                    {trans('New policy')}
                                </button>
                                <label className="flex flex-col gap-1.5">
                                    <span className="text-[12.5px]/4 text-fg-tertiary">{trans('Name')}</span>
                                    <input
                                        value={newPolicy.name}
                                        onChange={(event) => setNewPolicy((current) => ({ ...current, name: event.target.value }))}
                                        type="text"
                                        maxLength={60}
                                        required
                                        autoFocus
                                        placeholder={trans('e.g. Production')}
                                        className={fieldClass}
                                    />
                                </label>
                                <div className="dash-card flex flex-col">
                                    {policyRows.map(([key, title, body]) => (
                                        <label key={key} className="flex cursor-pointer items-center gap-4 border-b-[0.5px] border-edge-row px-4 py-2.5 last:border-b-0">
                                            <span className="flex min-w-0 grow flex-col">
                                                <span className="text-[13px]/5 font-medium text-fg-primary">{title}</span>
                                                <span className="text-[12.5px]/4 text-fg-tertiary">{body}</span>
                                            </span>
                                            <ToggleSwitch value={newPolicy[key]} onValueChange={(on) => setNewPolicy((current) => ({ ...current, [key]: on }))} label={title} />
                                        </label>
                                    ))}
                                </div>
                                <p className="text-[12.5px]/4 text-fg-muted">
                                    {trans('Health is always sent. Updates and the rest copy :name; change them in Manage policies.', {
                                        name: chosenPolicy?.name ?? trans('the default'),
                                    })}
                                </p>
                                {formError ? (
                                    <p role="alert" className="text-[13px]/5 text-status-down">
                                        {formError}
                                    </p>
                                ) : null}
                                <div className="flex justify-end gap-2">
                                    <DashButton size="sm" label={trans('Cancel')} onClick={() => setView('pick')} />
                                    <DashButton size="sm" type="submit" label={trans('Create policy')} loading={saving} disabled={!newPolicy.name.trim()} />
                                </div>
                            </form>
                        ) : (
                            <ol className="flex flex-col gap-[18px] p-5">
                                <li className="flex gap-3">
                                    <span
                                        className="flex size-[22px] shrink-0 items-center justify-center rounded-full border border-[#d4d4d4] text-[11px]/3.5 font-medium text-fg-muted dark:border-[#3d3d3d]"
                                        aria-hidden="true"
                                    >
                                        1
                                    </span>
                                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                                        <p className="text-[13.5px]/[22px] font-medium text-fg-primary">{trans('Run this on the server')}</p>
                                        <p className="text-[13px]/[19px] text-fg-tertiary">{trans('As root, or with sudo. It installs the ServerOS daemon and starts it.')}</p>
                                        <div className="mt-1.5 min-h-[104px] overflow-x-auto rounded-[8px] border-[0.5px] border-edge-row bg-[#f1f1f1] px-3.5 py-3 shadow-[inset_0_1px_2px_0_rgb(0_0_0/0.12)] dark:bg-[#101010] dark:shadow-[inset_0_1px_2px_0_rgb(0_0_0/0.5)]">
                                            {loading ? (
                                                <p className="flex items-center gap-2 text-[13px]/5 text-fg-tertiary">
                                                    <FilledIcon name="history" className="animate-spin text-fg-muted motion-reduce:animate-none" />
                                                    {trans('Preparing a one-use install command…')}
                                                </p>
                                            ) : error ? (
                                                <div className="flex flex-col items-start gap-2">
                                                    <p role="alert" className="text-[13px]/5 text-status-down">
                                                        {error}
                                                    </p>
                                                    <DashButton size="sm" label={trans('Try again')} onClick={() => void makeCommand()} />
                                                </div>
                                            ) : command ? (
                                                <code className={cn('block font-ui-mono text-[12px]/5 whitespace-pre text-fg-primary', full && 'break-all whitespace-pre-wrap')} aria-label={command}>
                                                    {lines.map((line, index) => (
                                                        <span key={index} className="block">
                                                            {line.map((token, at) => (
                                                                <Fragment key={at}>
                                                                    <span className={cn(token.tone === 'string' && 'text-fg-secondary', token.tone === 'flag' && 'text-fg-muted')}>{token.text}</span>
                                                                    {at < line.length - 1 && token.tone !== 'flag' && token.text !== '  ' ? ' ' : ''}
                                                                </Fragment>
                                                            ))}
                                                            {index < lines.length - 1 ? ' \\' : ''}
                                                        </span>
                                                    ))}
                                                </code>
                                            ) : null}
                                        </div>
                                        <div className="flex items-center gap-2 pt-1.5">
                                            <FilledIcon name="activity-fill" size={14} className="text-fg-muted" />
                                            <span className="text-[12px]/4 text-fg-muted">
                                                {countdown && state !== 'expired' ? trans('One use · expires in :time', { time: countdown }) : trans('One use · expires after 15 minutes')}
                                            </span>
                                            <span className="grow" />
                                            <DashButton variant="primary" icon="copy" label={trans('Copy command')} disabled={!command || state === 'expired'} onClick={() => void copyCommand()} />
                                        </div>
                                    </div>
                                </li>
                                <li className="flex gap-3">
                                    <span
                                        className="flex size-[22px] shrink-0 items-center justify-center rounded-full border border-[#d4d4d4] text-[11px]/3.5 font-medium text-fg-muted dark:border-[#3d3d3d]"
                                        aria-hidden="true"
                                    >
                                        2
                                    </span>
                                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                                        <p className="text-[13.5px]/[22px] font-medium text-fg-primary">{trans('It connects out and looks around')}</p>
                                        <p className="text-[13px]/[19px] text-fg-tertiary">
                                            {trans('The daemon connects to ServerOS over HTTPS and lists what’s already running and the ports it uses. It changes nothing.')}
                                        </p>
                                    </div>
                                </li>
                                <li className="flex gap-3" aria-live="polite">
                                    {state === 'expired' ? (
                                        <span
                                            className="flex size-[22px] shrink-0 items-center justify-center rounded-full bg-[#f5a833]/12 text-[12px] font-medium text-[#f5a833]"
                                            aria-hidden="true"
                                        >
                                            !
                                        </span>
                                    ) : (
                                        <span className="flex size-[22px] shrink-0 items-center justify-center rounded-full bg-[#87a3ff]/12" aria-hidden="true">
                                            <svg viewBox="0 0 12 12" className="size-3 animate-spin motion-reduce:animate-none">
                                                <circle cx="6" cy="6" r="4.8" fill="none" stroke="#87a3ff" strokeOpacity="0.25" strokeWidth="1.6" />
                                                <path d="M6 1.2a4.8 4.8 0 0 1 4.8 4.8" fill="none" stroke="#87a3ff" strokeWidth="1.6" strokeLinecap="round" />
                                            </svg>
                                        </span>
                                    )}
                                    <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
                                        <p className={cn('text-[13.5px]/[22px] font-medium', state === 'expired' ? 'text-[#f5a833]' : 'text-[#4d6fe8] dark:text-[#87a3ff]')}>
                                            {state === 'expired' ? trans('This command expired') : trans('Waiting for the daemon to enrol…')}
                                        </p>
                                        <p className="text-[13px]/[19px] text-fg-tertiary">
                                            {state === 'expired'
                                                ? trans('Each command works once and only for 15 minutes. Make a new one and run that instead.')
                                                : trans('Keep this open. The machine shows up in your list as soon as it says hello, and its setup carries on there.')}
                                        </p>
                                        {state === 'expired' ? <DashButton size="sm" className="mt-1" label={trans('Make a new command')} onClick={() => void makeCommand()} /> : null}
                                    </div>
                                </li>
                            </ol>
                        )}
                    </div>

                    {method === 'command' && view === 'pick' ? (
                        <div className="flex shrink-0 flex-wrap items-center gap-2 border-y-[0.5px] border-edge-row bg-[#f4f4f4] px-5 py-3 dark:bg-[#131313]">
                            <span className="text-[12.5px]/[18px] text-fg-tertiary">{trans('Follows')}</span>
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <button
                                        type="button"
                                        className="flex h-[26px] max-w-48 cursor-pointer items-center gap-1.5 rounded-[6px] border-[0.5px] border-[#d4d4d4] bg-white pr-[7px] pl-[9px] text-[12.5px]/[18px] font-medium text-fg-primary shadow-card focus-visible:outline-2 focus-visible:outline-(--ds-ring) disabled:opacity-60 dark:border-[#333] dark:bg-[#1f1f1f]"
                                        disabled={!options}
                                    >
                                        <FilledIcon name="sliders" size={13} className="text-fg-muted" />
                                        <span className="truncate">{chosenPolicy?.name ?? trans('Default policy')}</span>
                                        <FilledIcon name="chevrons-up-down" size={12} className="text-fg-muted" />
                                    </button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent className="ds-modal min-w-52 font-ui" align="start">
                                    {(options?.policies ?? []).map((policy) => (
                                        <DropdownMenuItem key={policy.id} onSelect={() => pickPolicy(policy.id)}>
                                            {policy.name}
                                            {policy.isDefault ? <span className="text-[12px] text-fg-muted">{trans('Default')}</span> : null}
                                            {policy.id === policyId ? <Check className="ml-auto size-3.5" /> : null}
                                        </DropdownMenuItem>
                                    ))}
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem onSelect={startPolicy}>
                                        <Plus className="size-4" strokeWidth={1.75} />
                                        {trans('New policy…')}
                                    </DropdownMenuItem>
                                    <DropdownMenuItem asChild>
                                        <a href={policiesUrl}>
                                            <FilledIcon name="settings-fill" />
                                            {trans('Manage policies')}
                                        </a>
                                    </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                            <span className="text-[12.5px]/[18px] text-fg-tertiary">{trans('Tags')}</span>
                            <TagPicker value={tagNames} onValueChange={setTagNames} tags={options?.tags ?? []} disabled={!options} />
                            <span className="grow" />
                            {optionsError ? (
                                <span className="text-[12px]/4 text-status-down" role="alert">
                                    {optionsError}
                                </span>
                            ) : (
                                <span className="text-[12px]/4 text-fg-faint">{sends}</span>
                            )}
                        </div>
                    ) : null}

                    {method === 'command' && view === 'pick' ? (
                        <p className="flex shrink-0 gap-2 px-5 pt-3 pb-3.5 text-[12px]/[18px] text-fg-muted">
                            <FilledIcon name="info-fill" size={14} className="mt-0.5 text-fg-muted" />
                            <span>
                                {trans('Needs Linux with systemd, sudo, curl and outbound HTTPS. The daemon runs as root.') + ' '}
                                <a
                                    href={`${page.props.appUrl}/install.sh`}
                                    target="_blank"
                                    rel="noopener"
                                    className="text-fg-secondary underline underline-offset-2 hover:text-fg-primary"
                                >
                                    {trans('Read the install script')}
                                </a>
                                {', ' + trans('or') + ' '}
                                <a href={`${page.props.appUrl}/security`} target="_blank" rel="noopener" className="text-fg-secondary underline underline-offset-2 hover:text-fg-primary">
                                    {trans('see what the daemon can and can’t do')}
                                </a>
                                .
                            </span>
                        </p>
                    ) : null}

                    <footer className="flex h-[58px] shrink-0 items-center gap-2.5 border-t-[0.5px] border-edge-row bg-[#f4f4f4] pr-3.5 pl-5 dark:bg-[#151515]">
                        <div className="min-w-0 flex-1">
                            <ExtensionSlot name="workspace/ConnectMachine/footer" parts={slotParts} />
                        </div>
                        <DialogClose asChild>
                            <DashButton label={trans('Close')} />
                        </DialogClose>
                    </footer>
                </DialogContent>
            </Dialog>
        </>
    );
}
