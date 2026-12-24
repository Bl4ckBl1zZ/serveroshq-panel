/** resources/js/components/machines/MovePanel.vue */
import { Fragment, useEffect, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import FilterPills from '@/ui/components/dash/FilterPills';
import type { FilterPill } from '@/ui/components/dash/FilterPills';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import type { DashStatus } from '@/ui/components/dash/StatusBadge';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import FieldSelect from '@/ui/components/machines/settings/FieldSelect';
import type { FieldOption } from '@/ui/components/machines/settings/FieldSelect';
import SettingsRow from '@/ui/components/machines/settings/SettingsRow';
import { errorMessage, failIfBad } from '@/ui/lib/errors';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';

type Verdict = {
    ready: boolean;
    blocking: string[];
    warnings: string[];
};

type Mode = 'machine' | 'apps';

/**
 * What moving only the apps would take, what moving the whole machine
 * would, and which of the two the check offers first.
 */
type Check = Verdict & {
    apps: { name: string; source: string; domains: string[]; data: string[] }[];
    machine: Verdict;
    mode: Mode;
};

/** A whole machine's copy and switch-over. */
type Clone = {
    step: string;
    progress: number | null;
    phase: string | null;
    copied: { bytes: number | null; files: number | null } | null;
    lastCopy: { bytes: number | null; files: number | null } | null;
    stopped: number;
    swapped: boolean;
    backBy: string | null;
    oldName: string;
    domains: { tunnel: boolean; cloudflare: string[]; manual: string[] } | null;
};

export type Move = {
    id: number;
    mode: Mode;
    state: string;
    round: number;
    error: string | null;
    from: { id: number; name: string; address: string | null };
    to: { id: number; name: string; address: string | null };
    domains: string[];
    stopped: number;
    firewall: { rule: string; state: string; error: string | null }[];
    tunnel: string | null;
    asksTunnelToken: boolean;
    clone: Clone | null;
    startedAt: string | null;
    apps: {
        name: string;
        state: string;
        error: string | null;
        copies: {
            container: string;
            method: string;
            state: string;
            bytes: number | null;
            error: string | null;
        }[];
    }[];
    can: {
        switch: boolean;
        rollBack: boolean;
        finish: boolean;
        cancel: boolean;
        retry: boolean;
    };
};

type Step = 'switch' | 'rollback' | 'finish' | 'cancel' | 'retry';

type Props = {
    machineId: number;
    machineName: string;
    targets: { id: number; name: string }[];
    move: Move | null;
    /** Whether this panel starts moves (SERVEROS_MOVES); one under way carries on either way. */
    enabled: boolean;
};

const STATES: Record<string, string> = {
    copying: 'Copying',
    ready: 'Ready to switch over',
    switching: 'Switching over',
    switched: 'Switched over',
    rolling_back: 'Rolling back',
    completed: 'Finished',
    rolled_back: 'Rolled back',
    cancelled: 'Cancelled',
    failed: 'Stopped by a problem',
    deploying: 'Deploying',
    deployed: 'Deployed',
    deploying_domains: 'Adding its domains',
    waiting: 'Waiting',
    sending: 'Sending',
    sent: 'Sent',
    restoring: 'Restoring',
    copied: 'Copied',
    opening: 'Opening',
    opened: 'Opened',
    closing: 'Closing',
    closed: 'Closed',
    removing_domains: 'Taking its domains off',
    removing: 'Removing',
    removed: 'Removed',
};

function label(state: string): string {
    return trans(STATES[state] ?? state);
}

/** How a state reads at a glance: done, at work, stopped by a problem, or over. */
function tone(state: string): DashStatus {
    if (state === 'failed') return 'down';
    if (['cancelled', 'rolled_back', 'removed', 'closed'].includes(state)) return 'stopped';
    if (['ready', 'switched', 'completed', 'deployed', 'copied', 'opened'].includes(state)) return 'live';

    return 'deploying';
}

const DOTS: Record<DashStatus, string> = {
    live: 'bg-status-live',
    deploying: 'bg-status-deploying',
    pending: 'bg-status-pending',
    down: 'bg-status-down',
    stopped: 'bg-status-stopped',
};

function size(bytes: number | null | undefined): string {
    if (bytes === null || bytes === undefined) return '';
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    let n = bytes;
    let i = 0;
    while (n >= 1024 && i < units.length - 1) {
        n /= 1024;
        i++;
    }

    return `${n.toFixed(i >= 3 ? 1 : 0)} ${units[i]}`;
}

/** A whole machine's first copy, at a glance. */
function firstCopy(move: Move): { tone: DashStatus; label: string; hint: string | null } | null {
    const clone = move.clone;
    if (!clone) return null;
    if (move.round === 1 && move.state === 'failed') return { tone: 'down', label: trans('Stopped by a problem'), hint: null };
    if (move.state === 'cancelled') return { tone: 'stopped', label: trans('Cancelled'), hint: null };
    if (clone.step === 'receiver') return { tone: 'deploying', label: trans('Setting up :to', { to: move.to.name }), hint: null };
    if (clone.step === 'sending') {
        return {
            tone: 'deploying',
            label: clone.progress === null ? trans('Copying') : trans('Copying, :percent%', { percent: String(clone.progress) }),
            hint: trans('Everything on :from keeps running while it copies.', { from: move.from.name }),
        };
    }

    return {
        tone: 'live',
        label: clone.copied?.bytes != null ? trans('Copied :size', { size: size(clone.copied.bytes) }) : trans('Copied'),
        hint: null,
    };
}

const SWITCH_STEPS = ['final', 'applying', 'rebooting', 'switched'] as const;
type SwitchStep = (typeof SWITCH_STEPS)[number];

function stepLabel(step: SwitchStep): string {
    return {
        final: trans('Last copy'),
        applying: trans('Putting it in place'),
        rebooting: trans('Restarting the new machine'),
        switched: trans('Taking over'),
    }[step];
}

/** The switch-over's steps: done, at work, stopped by a problem, or to come. `clock` is whether to show the browser's own time. */
function switchSteps(move: Move, clock: boolean): { key: SwitchStep; tone: DashStatus; label: string; detail: string | null }[] {
    const clone = move.clone;
    if (!clone || move.round !== 2 || !['switching', 'switched', 'completed', 'failed'].includes(move.state)) return [];
    const at = (SWITCH_STEPS as readonly string[]).indexOf(clone.step);

    return SWITCH_STEPS.map((key, i) => {
        const tone: DashStatus = clone.swapped || at > i ? 'live' : at === i ? (move.state === 'failed' ? 'down' : 'deploying') : 'pending';
        let detail: string | null = null;
        if (key === 'final' && at === i && clone.progress !== null) {
            detail = `${clone.progress}%`;
        } else if (key === 'final' && at > i && clone.lastCopy?.bytes != null) {
            detail = size(clone.lastCopy.bytes);
        } else if (key === 'rebooting' && at === i && clone.backBy && clock) {
            detail = trans('waiting until :time', { time: new Date(clone.backBy).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) });
        }

        return { key, tone, label: stepLabel(key), detail };
    });
}

function list(names: string[]): string {
    return names.join(', ');
}

async function request(url: string, body?: object): Promise<unknown> {
    const response = await fetch(url, {
        method: body === undefined ? 'GET' : 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'X-CSRF-TOKEN': document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    await failIfBad(response);

    return response.json();
}

/** What happened to an apps move, and what the step being confirmed does. */
function AppsNotes({ move, confirming }: { move: Move; confirming: 'start' | Step | null }) {
    const names = { from: move.from.name, to: move.to.name };

    return (
        <>
            {move.state === 'switched' && move.tunnel === 'moved' ? (
                <span>{trans('Traffic now goes through the Cloudflare Tunnel on :to, so DNS doesn’t need changing. :from’s apps stay stopped, ready to roll back to.', names)}</span>
            ) : move.state === 'switched' && move.domains.length ? (
                <span>
                    {trans('Point :domains at :address (:to). Each certificate is issued once its domain points there. :from’s apps stay stopped, ready to roll back to.', {
                        domains: list(move.domains),
                        address: move.to.address ?? '',
                        ...names,
                    })}
                </span>
            ) : null}
            {move.state === 'rolled_back' && move.domains.length && move.tunnel === null ? (
                <span>
                    {trans('If you pointed :domains at :to, point them back at :address (:from). Records in a connected Cloudflare account were pointed back for you.', {
                        domains: list(move.domains),
                        address: move.from.address ?? '',
                        ...names,
                    })}
                </span>
            ) : null}
            {confirming === 'switch' ? (
                <span>
                    {trans(
                        'This stops :from’s apps (its databases keep running), copies their data to :to again and gives the apps their domains there. They’re down from now until the domains point at :to. You’ll get alerts that :from’s apps stopped. Rolling back starts them again, but anything written on :to after the switch-over stays there.',
                        names,
                    )}
                </span>
            ) : null}
            {confirming === 'switch' && move.asksTunnelToken ? <span>{trans('Paste the token of :from’s Cloudflare Tunnel, so the tunnel moves with the apps.', { from: names.from })}</span> : null}
            {confirming === 'rollback' ? (
                <span>
                    {trans(
                        'This starts :from’s apps again, and keeps trying until they have if :from is offline. The copies on :to lose their domains, and records in a connected Cloudflare account point back at :from. Anything written on :to since the switch-over isn’t copied back.',
                        names,
                    )}
                </span>
            ) : null}
            {confirming === 'cancel' ? <span>{trans('The apps this move deployed on :to are removed from it, with the data copied there. Nothing on :from changes.', names)}</span> : null}
        </>
    );
}

/** What happened to a whole-machine move, and what the step being confirmed does. */
function MachineNotes({ move, clone, confirming }: { move: Move; clone: Clone; confirming: 'start' | Step | null }) {
    const names = { from: move.from.name, to: move.to.name };
    // Once the rows have swapped, the source is the new machine, and its address the new one.
    const address = move.from.address ?? '';

    return (
        <>
            {move.state === 'switched' ? (
                <>
                    {clone.domains?.tunnel ? <span>{trans('Traffic goes through the Cloudflare Tunnel, which moved with everything else, so DNS doesn’t need changing.')}</span> : null}
                    {clone.domains?.cloudflare.length ? (
                        <span>{trans(':domains point at :address now, through your Cloudflare account.', { domains: list(clone.domains.cloudflare), address })}</span>
                    ) : null}
                    {clone.domains?.manual.length ? <span>{trans('Point :domains at :address, the new machine’s address.', { domains: list(clone.domains.manual), address })}</span> : null}
                    <span>{trans('The old machine is “:old”, stopped. Remove it once you’re happy, or roll back to it.', { old: clone.oldName })}</span>
                </>
            ) : null}
            {move.state === 'rolled_back' && clone.domains?.manual.length ? (
                <span>
                    {trans('If you pointed :domains at the new machine, point them back at :address. Records in a connected Cloudflare account were pointed back for you.', {
                        domains: list(clone.domains.manual),
                        address,
                    })}
                </span>
            ) : null}
            {confirming === 'switch' ? (
                <span>
                    {trans(
                        'This stops everything on :from except the system itself, copies what changed to :to, puts it in place and restarts :to. Your apps and sites are down until :to is back, usually a few minutes. Then :from is the new machine, and the old one is kept, stopped, as “:old”.',
                        { ...names, old: clone.oldName },
                    )}
                </span>
            ) : null}
            {confirming === 'rollback' ? (
                <span>
                    {trans(
                        'This puts :from back on the old machine and starts what was stopped there, and stops everything on the new one. Records in a connected Cloudflare account point back at the old machine. Anything written on the new machine since the switch-over isn’t copied back.',
                        { from: names.from },
                    )}
                </span>
            ) : null}
            {confirming === 'cancel' ? <span>{trans('The copy sent to :to is deleted from it. Nothing on :from changes.', names)}</span> : null}
        </>
    );
}

export default function MovePanel({ machineId, machineName, targets, move, enabled }: Props) {
    const [target, setTarget] = useState<number | null>(targets[0]?.id ?? null);
    const [check, setCheck] = useState<Check | null>(null);
    // The whole machine when it can move, or only the apps ServerOS deployed.
    const [mode, setMode] = useState<Mode>('machine');
    const [current, setCurrent] = useState<Move | null>(move);
    const [busy, setBusy] = useState(false);
    const [checking, setChecking] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);
    const [confirming, setConfirming] = useState<'start' | Step | null>(null);
    // The source's Cloudflare Tunnel token, asked for at the switch-over.
    const [tunnelToken, setTunnelToken] = useState('');
    // Times in the browser's own clock and language wait until it renders.
    const mounted = useMounted();

    const options: FieldOption<number | null>[] = targets.map((machine) => ({ value: machine.id, label: machine.name }));
    const targetName = targets.find((machine) => machine.id === target)?.name ?? '';
    const modes: FilterPill<Mode>[] = [
        { value: 'machine', label: trans('The whole machine') },
        { value: 'apps', label: trans('Only its apps') },
    ];
    // What the chosen kind of move would take.
    const chosen: Verdict | null = check === null ? null : mode === 'machine' ? check.machine : check;
    const moving = current !== null && ['copying', 'ready', 'switching', 'switched', 'rolling_back', 'failed'].includes(current.state);
    // A move still at work, or a cancelled one still clearing the destination.
    const working = current !== null && (['copying', 'switching', 'rolling_back'].includes(current.state) || current.apps.some((app) => app.state === 'removing'));
    const following = working ? current.id : null;

    useEffect(() => {
        if (following === null) return;
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const follow = () => {
            timer = setTimeout(async () => {
                try {
                    const next = (await request(workspacePath(`/machines/${machineId}/moves/${following}`))) as Move;
                    if (!stopped) setCurrent(next);
                } catch {
                    // Try again on the next round.
                }
                if (!stopped) follow();
            }, 5000);
        };
        follow();

        return () => {
            stopped = true;
            clearTimeout(timer);
        };
    }, [following, machineId]);

    function choose(value: number | null): void {
        setTarget(value);
        setCheck(null);
        setProblem(null);
        setConfirming(null);
    }

    async function run(action: () => Promise<void>): Promise<void> {
        setBusy(true);
        setProblem(null);
        try {
            await action();
        } catch (e) {
            setProblem(errorMessage(e));
        } finally {
            setBusy(false);
        }
    }

    async function runCheck(): Promise<void> {
        setChecking(true);
        await run(async () => {
            const found = (await request(workspacePath(`/machines/${machineId}/move-check`), { to: target })) as Check;
            setCheck(found);
            setMode(found.mode);
        });
        setChecking(false);
    }

    function start(): Promise<void> {
        return run(async () => {
            setCurrent((await request(workspacePath(`/machines/${machineId}/moves`), { to: target, mode })) as Move);
            setCheck(null);
            setConfirming(null);
        });
    }

    async function step(name: Step): Promise<void> {
        if (current === null) return;
        await run(async () => {
            const body = name === 'switch' && current.asksTunnelToken ? { tunnel_token: tunnelToken } : {};
            setCurrent((await request(workspacePath(`/machines/${machineId}/moves/${current.id}/${name}`), body)) as Move);
            setConfirming(null);
            setTunnelToken('');
        });
    }

    const copy = current?.mode === 'machine' ? firstCopy(current) : null;
    const steps = current?.mode === 'machine' ? switchSteps(current, mounted) : [];

    return (
        <DashTray
            stacked
            panelClass="gap-1 px-[18px] pt-3 pb-1"
            icon="machines-fill"
            title={trans('Move to another machine')}
            actions={current ? <StatusBadge status={tone(current.state)} label={label(current.state)} /> : null}
        >
            <SettingsRow
                label={trans('Machine file')}
                hint={
                    enabled || current
                        ? trans('The apps ServerOS deployed on :name and their settings, without the settings’ values.', { name: machineName })
                        : trans(
                              'The machine file lists the apps ServerOS deployed on :name and their settings, without the settings’ values. Build and start commands are in it as written. Check what a move to another machine would take. Nothing is changed on either machine.',
                              { name: machineName },
                          )
                }
            >
                <a href={workspacePath(`/machines/${machineId}/machine-file`)} className="dash-button dash-button--secondary dash-button--sm" download>
                    <FilledIcon name="download" className="size-3.5" />
                    {trans('Download')}
                </a>
            </SettingsRow>

            {!moving ? (
                <SettingsRow
                    label={trans('Move it')}
                    hint={
                        targets.length === 0
                            ? trans('Add another machine to this workspace to check a move.')
                            : enabled || current
                              ? trans(
                                    'Copies everything on :name to a fresh machine, or only the apps ServerOS deployed. :name keeps running until you switch over, and stays there to roll back to.',
                                    { name: machineName },
                                )
                              : null
                    }
                >
                    {targets.length > 0 ? (
                        <>
                            <FieldSelect value={target} onValueChange={choose} options={options} label={trans('Machine to move to')} width={180} disabled={busy} />
                            <DashButton size="sm" label={checking ? trans('Checking…') : trans('Check the move')} loading={checking} disabled={busy || target === null} onClick={runCheck} />
                        </>
                    ) : null}
                </SettingsRow>
            ) : null}

            {problem ? (
                <p className="py-2.5 text-[12px]/4 text-status-down" role="alert">
                    {problem}
                </p>
            ) : null}

            {check && chosen && !moving ? (
                <SettingsRow
                    stack
                    labelSlot={
                        <div className="flex flex-col gap-1.5" role="status">
                            {check.machine.ready ? <FilterPills value={mode} onValueChange={setMode} className="mb-1 self-start" options={modes} label={trans('What to move')} /> : null}
                            <span className={cn('text-[13px]/5 tracking-[-0.005em]', chosen.ready ? 'text-fg-primary' : 'text-status-down')}>
                                {chosen.ready ? trans('Nothing blocks a move to :to.', { to: targetName }) : trans('This move can’t start yet.')}
                            </span>
                            {chosen.blocking.length ? (
                                <ul className="flex list-disc flex-col gap-1 pl-4 text-[12px]/4 text-status-down">
                                    {chosen.blocking.map((line) => (
                                        <li key={line}>{line}</li>
                                    ))}
                                </ul>
                            ) : null}
                            {chosen.warnings.length ? (
                                <ul className="flex list-disc flex-col gap-1 pl-4 text-[12px]/4 text-fg-muted">
                                    {chosen.warnings.map((line) => (
                                        <li key={line}>{line}</li>
                                    ))}
                                </ul>
                            ) : null}
                            {!check.machine.ready ? (
                                <>
                                    <span className="pt-1 text-[12px]/4 text-fg-secondary">
                                        {trans('Only the apps ServerOS deployed can move to :to. The whole machine can’t, because:', { to: targetName })}
                                    </span>
                                    <ul className="flex list-disc flex-col gap-1 pl-4 text-[12px]/4 text-fg-muted">
                                        {check.machine.blocking.map((line) => (
                                            <li key={line}>{line}</li>
                                        ))}
                                    </ul>
                                </>
                            ) : null}
                            {chosen.ready && !enabled ? (
                                <span className="text-[12px]/4 text-fg-muted">
                                    {trans('Moving apps isn’t turned on for this panel. Set SERVEROS_MOVES=true in its environment to start one.')}
                                </span>
                            ) : null}
                            {chosen.ready && enabled && confirming === 'start' ? (
                                <span className="text-[12px]/4 text-fg-muted">
                                    {mode === 'machine'
                                        ? trans('Everything on :from is copied to :to while it keeps running. Nothing on :from changes until you switch over.', { to: targetName, from: machineName })
                                        : trans('Each app is deployed on :to without its domains, and its data is copied there. Nothing on :from changes until you switch over.', {
                                              to: targetName,
                                              from: machineName,
                                          })}
                                </span>
                            ) : null}
                        </div>
                    }
                >
                    {chosen.ready && enabled ? (
                        <div className="flex gap-2">
                            {confirming !== 'start' ? (
                                <DashButton size="sm" variant="primary" label={trans('Start the move')} disabled={busy} onClick={() => setConfirming('start')} />
                            ) : (
                                <>
                                    <DashButton size="sm" label={trans('Not now')} disabled={busy} onClick={() => setConfirming(null)} />
                                    <DashButton size="sm" variant="primary" label={trans('Yes, start moving')} loading={busy} disabled={busy} onClick={start} />
                                </>
                            )}
                        </div>
                    ) : null}
                </SettingsRow>
            ) : null}

            {current ? (
                <>
                    <SettingsRow
                        label={trans(':from to :to', { from: current.from.name, to: current.to.name })}
                        hint={current.startedAt && mounted ? trans('Started :time', { time: timeAgo(current.startedAt) }) : null}
                        below={
                            current.error ? (
                                <p className="pt-1.5 text-[12px]/4 text-status-down" role="alert">
                                    {current.error}
                                </p>
                            ) : null
                        }
                    />

                    {copy ? (
                        <>
                            <SettingsRow label={trans('Copy of everything on :from', { from: current.from.name })} hint={copy.hint}>
                                <span className="flex items-center gap-1.5 text-[12px]/4 text-fg-secondary tabular-nums">
                                    <span className={cn('size-1.5 rounded-full', DOTS[copy.tone])} aria-hidden="true" />
                                    {copy.label}
                                </span>
                            </SettingsRow>
                            {steps.length ? (
                                <SettingsRow stack label={trans('Switch-over')}>
                                    <ol className="flex flex-col gap-1.5" aria-live="polite">
                                        {steps.map((item) => (
                                            <li key={item.key} className="flex items-center gap-2 text-[12px]/4 tabular-nums">
                                                <span className={cn('size-1.5 shrink-0 rounded-full', DOTS[item.tone])} aria-hidden="true" />
                                                <span className={item.tone === 'pending' ? 'text-fg-muted' : 'text-fg-secondary'}>{item.label}</span>
                                                {item.detail ? <span className="text-fg-muted">· {item.detail}</span> : null}
                                            </li>
                                        ))}
                                    </ol>
                                </SettingsRow>
                            ) : null}
                        </>
                    ) : null}

                    {current.apps.map((app) => (
                        <SettingsRow
                            key={app.name}
                            labelSlot={
                                <>
                                    <span className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary">{app.name}</span>
                                    {app.copies.map((item) => (
                                        <span key={item.container} className="truncate text-[12px]/4 text-fg-muted tabular-nums">
                                            <span className="font-ui-mono text-[11.5px]">{item.container}</span> · {item.method} · {label(item.state)}
                                            {item.bytes !== null ? <> · {size(item.bytes)}</> : null}
                                        </span>
                                    ))}
                                </>
                            }
                            below={
                                <>
                                    {app.error ? (
                                        <p className="pt-1.5 text-[12px]/4 text-status-down" role="alert">
                                            {app.error}
                                        </p>
                                    ) : null}
                                    {app.copies.map((item) =>
                                        item.error ? (
                                            <p key={item.container} className="pt-1.5 text-[12px]/4 text-status-down" role="alert">
                                                {item.error}
                                            </p>
                                        ) : null,
                                    )}
                                </>
                            }
                        >
                            <span className="flex items-center gap-1.5 text-[12px]/4 text-fg-secondary">
                                <span className={cn('size-1.5 rounded-full', DOTS[tone(app.state)])} aria-hidden="true" />
                                {label(app.state)}
                            </span>
                        </SettingsRow>
                    ))}

                    {current.firewall.length ? (
                        <SettingsRow
                            label={trans('Ports opened on :to', { to: current.to.name })}
                            hint={
                                current.firewall.some((entry) => entry.state === 'failed')
                                    ? trans('Some ports couldn’t be opened on :to. Open them in its firewall yourself.', { to: current.to.name })
                                    : null
                            }
                        >
                            <span className="font-ui-mono text-[12px]/4 text-fg-secondary tabular-nums">
                                {current.firewall.map((entry, i) => (
                                    <Fragment key={entry.rule}>
                                        {i > 0 ? ', ' : ''}
                                        {entry.rule} <span className="font-sans text-fg-muted">({label(entry.state)})</span>
                                    </Fragment>
                                ))}
                            </span>
                        </SettingsRow>
                    ) : null}

                    <SettingsRow
                        stack
                        labelSlot={
                            <div className="flex flex-col gap-1.5 text-[12px]/4 text-fg-muted" aria-live="polite">
                                {current.mode !== 'machine' ? (
                                    <AppsNotes move={current} confirming={confirming} />
                                ) : current.clone ? (
                                    <MachineNotes move={current} clone={current.clone} confirming={confirming} />
                                ) : null}
                            </div>
                        }
                    >
                        {confirming === 'switch' && current.asksTunnelToken ? (
                            <label className="dash-field max-w-md">
                                <span className="sr-only">{trans('Tunnel token')}</span>
                                <input
                                    value={tunnelToken}
                                    onChange={(event) => setTunnelToken(event.target.value)}
                                    type="password"
                                    autoComplete="off"
                                    spellCheck={false}
                                    placeholder={trans('eyJhIjoi… or the whole install command')}
                                    disabled={busy}
                                />
                            </label>
                        ) : null}
                        <div className="ml-auto flex flex-wrap justify-end gap-2">
                            {confirming === null ? (
                                <>
                                    {current.can.cancel ? <DashButton size="sm" label={trans('Cancel the move')} disabled={busy} onClick={() => setConfirming('cancel')} /> : null}
                                    {current.can.rollBack ? <DashButton size="sm" label={trans('Roll back')} disabled={busy} onClick={() => setConfirming('rollback')} /> : null}
                                    {current.can.retry ? <DashButton size="sm" label={trans('Try again')} loading={busy} disabled={busy} onClick={() => step('retry')} /> : null}
                                    {current.can.finish ? (
                                        <DashButton size="sm" variant="primary" label={trans('Finish the move')} loading={busy} disabled={busy} onClick={() => step('finish')} />
                                    ) : null}
                                    {current.can.switch ? <DashButton size="sm" variant="primary" label={trans('Switch over')} disabled={busy} onClick={() => setConfirming('switch')} /> : null}
                                </>
                            ) : confirming !== 'start' ? (
                                <>
                                    <DashButton size="sm" label={trans('Not now')} disabled={busy} onClick={() => setConfirming(null)} />
                                    <DashButton
                                        size="sm"
                                        variant={confirming === 'cancel' ? 'danger' : 'primary'}
                                        label={confirming === 'switch' ? trans('Yes, switch over') : confirming === 'rollback' ? trans('Yes, roll back') : trans('Yes, cancel it')}
                                        loading={busy}
                                        disabled={busy || (confirming === 'switch' && current.asksTunnelToken && tunnelToken.trim() === '')}
                                        onClick={() => step(confirming)}
                                    />
                                </>
                            ) : null}
                        </div>
                    </SettingsRow>
                </>
            ) : null}
        </DashTray>
    );
}
