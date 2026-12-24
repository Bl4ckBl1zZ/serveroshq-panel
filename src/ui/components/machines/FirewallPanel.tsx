/** resources/js/components/machines/FirewallPanel.vue */
'use client';

import { useEffect, useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FirewallExposure, FirewallView } from '@/ui/components/machines/machines';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { SelectMenu } from '@/ui/components/ui/select';
import SideRail from '@/ui/components/workspace/SideRail';
import { describe, errorMessage, jobReason } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';

type Props = {
    machineId: number;
    machineName: string;
    firewall: FirewallView | null;
    warnings: string[];
    canManage: boolean;
    online: boolean;
    className?: string;
};

type Port = FirewallView['ports'][number];
type Tone = 'neutral' | 'good' | 'warn' | 'bad';

function exposures(): Record<FirewallExposure | 'bound', { label: string; tone: Tone }> {
    return {
        open: { label: trans('Open to the internet'), tone: 'neutral' },
        restricted: { label: trans('Some addresses only'), tone: 'good' },
        blocked: { label: trans('Closed by the firewall'), tone: 'good' },
        docker: { label: trans('Published by Docker'), tone: 'warn' },
        unknown: { label: trans('May be open'), tone: 'warn' },
        bound: { label: trans('Listening publicly'), tone: 'neutral' },
    };
}

const toneText: Record<Tone, string> = {
    neutral: 'text-fg-secondary',
    good: 'text-status-live',
    warn: 'text-status-pending',
    bad: 'text-status-down',
};

const toneDot: Record<Tone, string> = {
    neutral: 'bg-fg-faint',
    good: 'bg-status-live',
    warn: 'bg-status-pending',
    bad: 'bg-status-down',
};

function reachable(port: Port): boolean {
    return ['open', 'docker', 'unknown', null].includes(port.exposure);
}

function exposure(port: Port): { label: string; tone: Tone } {
    const found = exposures()[port.exposure ?? 'bound'];

    return port.what && reachable(port) ? { ...found, tone: 'bad' } : found;
}

/** Why the firewall can't be trusted to block anything, or null when it does. */
function problemOf(f: FirewallView | null): string | null {
    if (!f) return null;
    if (!f.supported) {
        return trans(':unavailable Until then, every port listening publicly is shown as reachable.', { unavailable: String(f.unavailable ?? '') });
    }
    if (!f.installed || !f.active || f.backend === 'none') {
        return f.unavailable ?? trans('No firewall is on.');
    }
    if (f.defaultIncoming === null) {
        return f.notes[0] ?? trans('Couldn’t read :backend’s rules.', { backend: String(f.backend) });
    }
    if (f.defaultIncoming === 'allow') {
        return trans(
            f.backend === 'ufw'
                ? ':backend is on and allows incoming connections unless a rule says otherwise.'
                : ':backend allows incoming connections unless a rule says otherwise.',
            { backend: String(f.backend ?? '') },
        );
    }

    return null;
}

function stateOf(f: FirewallView | null): { text: string; tone: string } {
    if (!f?.supported) return { text: '–', tone: 'text-fg-muted' };
    if (f.backend === 'none') return { text: trans('None set'), tone: 'text-status-pending' };
    if (!f.installed) return { text: trans('Not installed'), tone: 'text-status-pending' };

    return f.active ? { text: trans('On'), tone: 'text-status-live' } : { text: trans('Off'), tone: 'text-status-pending' };
}

function incomingOf(f: FirewallView | null): { text: string; tone: string } {
    if (f?.supported && (!f.installed || !f.active || f.backend === 'none')) {
        return { text: trans('Allowed'), tone: 'text-status-pending' };
    }
    switch (f?.defaultIncoming) {
        case 'deny':
        case 'reject':
            return { text: trans('Blocked'), tone: 'text-fg-primary' };
        case 'limit':
            return { text: trans('Rate limited'), tone: 'text-status-pending' };
        case 'allow':
            return { text: trans('Allowed'), tone: 'text-status-pending' };
        default:
            return { text: '–', tone: 'text-fg-muted' };
    }
}

function verdicts(): Record<FirewallView['rules'][number]['verdict'], string> {
    return {
        allow: trans('Allow'),
        limit: trans('Limit'),
        deny: trans('Deny'),
        reject: trans('Reject'),
    };
}

const RULES_SHOWN = 8;
const heading = 'text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary';
const badge = 'flex h-5 items-center rounded-[6px] border-[0.5px] border-edge-card bg-surface-badge px-1.5';

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

export default function FirewallPanel({ machineId, machineName, firewall, warnings, canManage, online, className }: Props) {
    const ports = firewall?.ports ?? [];
    const hasReasons = ports.some((p) => p.because);
    const rules = firewall?.supported ? firewall.rules : [];
    const managed = rules.filter((r) => r.managed).length;
    const counts = {
        open: ports.filter(reachable).length,
        restricted: ports.filter((p) => p.exposure === 'restricted').length,
        closed: ports.filter((p) => p.exposure === 'blocked').length,
        databases: ports.filter((p) => p.what && reachable(p)).length,
    };
    const problem = problemOf(firewall);
    const state = stateOf(firewall);
    const incoming = incomingOf(firewall);

    const notes: { text: string; warn: boolean }[] = [];
    if (firewall?.unreadable) {
        notes.push({
            warn: ports.some((p) => p.exposure === 'unknown'),
            text:
                firewall.unreadable === 1
                    ? trans('1 rule depends on a network interface or another chain that ServerOS doesn’t check. Ports that rule could open show as “May be open”.')
                    : trans(
                          ':unreadable rules depend on a network interface or another chain that ServerOS doesn’t check. Ports those rules could open show as “May be open”.',
                          { unreadable: String(firewall.unreadable) },
                      ),
        });
    }
    // The notice above already says the first note when the rules couldn't be read.
    const said = problem === firewall?.notes[0] ? firewall?.notes[0] : undefined;
    for (const note of [...(firewall?.notes ?? []).filter((n) => n !== said), ...warnings]) {
        notes.push({ text: note, warn: false });
    }

    const canChange = canManage && online && firewall?.supported === true;

    const [busy, setBusyState] = useState<string | null>(null);
    // The latest busy key for change() (state in its closure can lag a click behind).
    const busyNow = useRef<string | null>(null);
    const poll = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => () => clearTimeout(poll.current), []);

    function setBusy(value: string | null): void {
        busyNow.current = value;
        setBusyState(value);
    }

    async function change(action: 'open' | 'close', port: number, proto: string): Promise<void> {
        if (busyNow.current) return;
        const key = `${port}/${proto}`;
        setBusy(key);

        try {
            const response = await fetch(workspacePath(`/machines/${machineId}/firewall`), {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-TOKEN': csrf(),
                },
                body: JSON.stringify({ action, port, proto }),
            });
            const body = await response.json().catch(() => ({}));
            if (response.status !== 202) {
                throw new Error(describe(response.status, body));
            }
            await follow(body.jobId, key, action);
        } catch (e) {
            toast.error(errorMessage(e));
        } finally {
            setBusy(null);
        }
    }

    function follow(jobId: string, key: string, action: 'open' | 'close'): Promise<void> {
        let tries = 0;

        return new Promise((resolve, reject) => {
            const check = async () => {
                try {
                    const response = await fetch(workspacePath(`/machines/${machineId}/firewall/${jobId}`), {
                        credentials: 'same-origin',
                        headers: { Accept: 'application/json' },
                    });
                    const job = await response.json().catch(() => null);
                    if (!response.ok) {
                        reject(new Error(describe(response.status, job)));

                        return;
                    }
                    if (job?.state === 'succeeded') {
                        toast.success(
                            action === 'open'
                                ? trans(':key is open to the internet.', {
                                      key: String(key),
                                  })
                                : trans(':key is closed to the internet.', {
                                      key: String(key),
                                  }),
                        );
                        router.reload({
                            only: ['machine'],
                            onFinish: () => resolve(),
                        });

                        return;
                    }
                    if (['failed', 'refused', 'timed_out', 'cancelled', 'stale'].includes(job?.state)) {
                        setTimeout(() => router.reload({ only: ['machine'] }), 8000);
                        reject(
                            new Error(
                                jobReason(
                                    job?.error,
                                    trans('The machine didn’t change :key.', {
                                        key: String(key),
                                    }),
                                ),
                            ),
                        );

                        return;
                    }
                    if (++tries >= 60) {
                        reject(new Error(trans('The machine is taking a while. The change will show here when it’s done.')));

                        return;
                    }
                    poll.current = setTimeout(check, 1500);
                } catch (e) {
                    reject(e);
                }
            };
            poll.current = setTimeout(check, 1000);
        });
    }

    const [closing, setClosing] = useState<Port | null>(null);

    function confirmClose(): void {
        const port = closing;
        setClosing(null);
        if (port) void change('close', port.port, port.proto);
    }

    function closeRefusal(port: Port): string | null {
        if (port.ssh) return trans('SSH stays open so nobody gets locked out.');
        if (port.exposure === 'docker') {
            return trans('Docker publishes this port, so the firewall can’t close it. Publish it on 127.0.0.1 instead.');
        }

        return firewall?.unavailable ?? null;
    }

    const [changing, setChanging] = useState(false);
    const [customPort, setCustomPort] = useState<number | null>(null);
    const [customProto, setCustomProto] = useState('tcp');
    const customValid = customPort !== null && Number.isInteger(customPort) && customPort >= 1 && customPort <= 65535;

    function openCustom(): void {
        if (!customValid) return;
        setChanging(false);
        void change('open', customPort as number, customProto);
    }

    function closeCustom(): void {
        if (!customValid) return;
        const port = customPort as number;
        const listening = firewall?.ports.find((p) => p.port === port && p.proto === customProto);
        const candidate: Port = listening ?? {
            port,
            proto: customProto,
            process: null,
            exposure: null,
            because: null,
            what: null,
            ssh: port === 22,
        };
        const refusal = closeRefusal(candidate);
        if (refusal) {
            toast.error(refusal);

            return;
        }
        setChanging(false);
        setClosing(candidate);
    }

    const [allRules, setAllRules] = useState(false);
    const shownRules = allRules ? rules : rules.slice(0, RULES_SHOWN);
    const dialogClass = 'workspace-panel ds-modal gap-0 !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-md';
    const footerClass = 'flex items-center justify-end gap-2 border-t-[0.5px] border-edge bg-surface-card-footer py-3 pr-4 pl-5';

    return (
        <div className={cn('flex min-h-full flex-col xl:flex-row', className)}>
            <div className="flex min-w-0 flex-col gap-3 px-6 py-4 xl:flex-1">
                {problem ? (
                    <div
                        className="flex items-start gap-2.5 rounded-[10px] border-[0.5px] border-[rgba(245,168,51,0.22)] bg-[rgba(245,168,51,0.07)] px-[18px] py-3 text-[13px]/5 tracking-[-0.005em] text-fg-secondary"
                        role="status"
                    >
                        <FilledIcon name="info-fill" size={15} className="mt-[3px] shrink-0 text-status-pending" />
                        <p>{problem}</p>
                    </div>
                ) : null}

                <DashTray
                    icon="lock-fill"
                    title={trans('Listening ports')}
                    meta={ports.length ? trans(':open of :total open to the internet', { open: String(counts.open), total: String(ports.length) }) : null}
                    panelClass="px-[18px] pt-2 pb-1"
                    actions={
                        canChange ? (
                            <DashButton size="sm" icon="plus-fill" label={trans('Open or close a port')} disabled={busy !== null} onClick={() => setChanging(true)} />
                        ) : null
                    }
                >
                    {ports.length ? (
                        <div className="overflow-x-auto">
                            <div className="flex min-w-[640px] flex-col">
                                <div className="flex h-8 items-center gap-3 border-b-[0.5px] border-edge-tabs text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                                    <span className="w-[96px] shrink-0">{trans('Port')}</span>
                                    <span className={hasReasons ? 'w-[150px] shrink-0' : 'min-w-0 flex-1'}>{trans('Program')}</span>
                                    {hasReasons ? <span className="min-w-0 flex-1">{trans('Because of')}</span> : null}
                                    <span className="w-[172px] shrink-0">{trans('From the internet')}</span>
                                    {canChange ? <span className="w-[64px] shrink-0" /> : null}
                                </div>

                                {ports.map((port) => {
                                    const key = `${port.port}/${port.proto}`;
                                    const shown = exposure(port);

                                    return (
                                        <div key={key} className="flex h-[46px] items-center gap-3 border-b-[0.5px] border-edge-tabs last:border-b-0">
                                            <span className="w-[96px] shrink-0 font-ui-mono text-[12.5px]/5 text-fg-primary tabular-nums">
                                                {port.port}
                                                <span className="text-fg-faint">/{port.proto}</span>
                                            </span>
                                            <span className={cn('flex items-baseline gap-1.5', hasReasons ? 'w-[150px] shrink-0' : 'min-w-0 flex-1')}>
                                                <span className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary">{port.what ?? port.process ?? trans('Unknown process')}</span>
                                                {port.what && port.process ? <span className="truncate font-ui-mono text-[11px] text-fg-faint">{port.process}</span> : null}
                                            </span>
                                            {hasReasons ? (
                                                <span className="min-w-0 flex-1 truncate text-[12px]/4 tracking-[-0.005em] text-fg-muted" title={port.because ?? undefined}>
                                                    {port.because ?? '–'}
                                                </span>
                                            ) : null}
                                            <span className={cn('flex w-[172px] shrink-0 items-center gap-2 text-[13px]/5 tracking-[-0.005em]', toneText[shown.tone])}>
                                                <span className={cn('size-1.5 shrink-0 rounded-full', toneDot[shown.tone])} aria-hidden="true" />
                                                <span className="truncate">{shown.label}</span>
                                            </span>
                                            {canChange ? (
                                                <span className="flex w-[64px] shrink-0 justify-end">
                                                    {port.exposure === 'blocked' || port.exposure === 'restricted' ? (
                                                        <DashButton
                                                            size="sm"
                                                            label={trans('Open')}
                                                            loading={busy === key}
                                                            disabled={busy !== null}
                                                            onClick={() => void change('open', port.port, port.proto)}
                                                        />
                                                    ) : (
                                                        <DashButton
                                                            size="sm"
                                                            label={trans('Close')}
                                                            loading={busy === key}
                                                            disabled={busy !== null || closeRefusal(port) !== null}
                                                            title={closeRefusal(port) ?? undefined}
                                                            onClick={() => setClosing(port)}
                                                        />
                                                    )}
                                                </span>
                                            ) : null}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    ) : (
                        <p className="py-5 text-center text-[13px]/5 tracking-[-0.005em] text-fg-muted">{trans('Nothing is listening beyond the machine itself.')}</p>
                    )}
                </DashTray>

                {rules.length ? (
                    <DashTray
                        icon="table-fill"
                        title={trans('Rules')}
                        meta={trans('In the order :backend checks them', { backend: String(firewall?.backend ?? '') })}
                        panelClass="px-[18px] pt-1 pb-1"
                    >
                        <div className="overflow-x-auto">
                            <div className="flex min-w-[560px] flex-col">
                                {shownRules.map((rule, index) => (
                                    <div key={index} className="flex min-h-[42px] items-center gap-3 border-b-[0.5px] border-edge-tabs py-2 last:border-b-0">
                                        <span className="w-5 shrink-0 text-right text-[12px]/4 text-fg-faint tabular-nums">{index + 1}</span>
                                        <span className="min-w-0 flex-1 font-ui-mono text-[12px]/5 break-all text-fg-primary">{rule.text}</span>
                                        <span className="flex shrink-0 items-center gap-1.5 text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                                            {rule.managed ? <span className={badge}>{trans('Added by ServerOS')}</span> : null}
                                            {rule.ipv6 ? <span className={badge}>{trans('IPv6 only')}</span> : null}
                                            {rule.opaque ? (
                                                <span
                                                    className="flex h-5 items-center rounded-[6px] border-[0.5px] border-[rgba(245,168,51,0.3)] bg-[rgba(245,168,51,0.08)] px-1.5 text-status-pending"
                                                    title={trans(
                                                        'This rule depends on a network interface or another chain that ServerOS doesn’t check, so ServerOS can’t tell which connections it allows. ServerOS never changes it, and ports it could open show as “May be open”.',
                                                    )}
                                                >
                                                    {trans('Partly checked')}
                                                </span>
                                            ) : null}
                                        </span>
                                        <span
                                            className={cn(
                                                'w-[52px] shrink-0 text-right text-[13px]/5 tracking-[-0.005em]',
                                                rule.verdict === 'allow' || rule.verdict === 'limit' ? 'text-fg-secondary' : 'text-fg-muted',
                                            )}
                                        >
                                            {verdicts()[rule.verdict]}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </div>
                        {rules.length > RULES_SHOWN ? (
                            <button
                                type="button"
                                className="flex h-9 w-full cursor-pointer items-center justify-center border-t-[0.5px] border-edge-tabs text-[12.5px]/4 tracking-[-0.005em] text-fg-tertiary hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                aria-expanded={allRules}
                                onClick={() => setAllRules(!allRules)}
                            >
                                {allRules ? trans('Show fewer') : trans('Show all :count rules', { count: String(rules.length) })}
                            </button>
                        ) : null}
                    </DashTray>
                ) : null}
            </div>

            <SideRail>
                {firewall?.supported || !firewall ? (
                    <section className="flex flex-col gap-2.5">
                        <h2 className={heading}>{trans('Firewall')}</h2>
                        {firewall ? (
                            [
                                {
                                    key: 'backend',
                                    label: trans('Uses'),
                                    detail: trans('Set in daemon.toml'),
                                    value: firewall.backend === 'none' ? trans('Nothing') : (firewall.backend ?? '–'),
                                    tone: 'text-fg-primary',
                                },
                                { key: 'state', label: trans('State'), detail: trans('Whether it filters anything'), value: state.text, tone: state.tone },
                                { key: 'incoming', label: trans('Incoming'), detail: trans('When no rule matches'), value: incoming.text, tone: incoming.tone },
                                {
                                    key: 'rules',
                                    label: trans('Rules'),
                                    detail: managed === 1 ? trans('1 added by ServerOS') : trans(':count added by ServerOS', { count: String(managed) }),
                                    value: String(rules.length),
                                    tone: 'text-fg-primary tabular-nums',
                                },
                            ].map((row) => (
                                <div key={row.key} className="flex items-center gap-2.5">
                                    <span className="flex min-w-0 flex-1 flex-col">
                                        <span className="text-[13px]/5 tracking-[-0.005em] text-fg-secondary">{row.label}</span>
                                        <span className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">{row.detail}</span>
                                    </span>
                                    <span className={cn('text-[13px]/5 tracking-[-0.005em]', row.tone)}>{row.value}</span>
                                </div>
                            ))
                        ) : (
                            <p className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">{trans('Shows up after :name’s first scan.', { name: machineName })}</p>
                        )}
                    </section>
                ) : null}

                {ports.length ? (
                    <section className="flex flex-col gap-2.5">
                        <h2 className={heading}>{trans('From the internet')}</h2>
                        <div className="grid grid-cols-2 overflow-hidden rounded-[7px] border-[0.5px] border-edge-card bg-surface-field shadow-field">
                            {[
                                { label: trans('Open ports'), value: counts.open, tone: 'text-fg-primary' },
                                { label: trans('Some addresses'), value: counts.restricted, tone: 'text-fg-primary' },
                                { label: trans('Closed ports'), value: counts.closed, tone: 'text-fg-primary' },
                                { label: trans('Databases open'), value: counts.databases, tone: counts.databases ? 'text-status-down' : 'text-fg-primary' },
                            ].map((cell, index) => (
                                <span
                                    key={index}
                                    className={cn('flex flex-col px-2.5 py-2', index % 2 === 1 && 'border-l-[0.5px] border-edge-card', index > 1 && 'border-t-[0.5px] border-edge-card')}
                                >
                                    <span className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">{cell.label}</span>
                                    <span className={cn('text-[15px]/5 font-medium tracking-[-0.01em] tabular-nums', cell.tone)}>{cell.value}</span>
                                </span>
                            ))}
                        </div>
                        <p className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">{trans('Ports listening beyond :name itself, as of its last scan.', { name: machineName })}</p>
                    </section>
                ) : null}

                {notes.length ? (
                    <section className="flex flex-col gap-2">
                        <h2 className={heading}>{trans('Notes')}</h2>
                        {notes.map((note, index) => (
                            <p key={index} className={cn('text-[12px]/[18px] tracking-[-0.005em]', note.warn ? 'text-status-pending' : 'text-fg-muted')}>
                                {note.text}
                            </p>
                        ))}
                    </section>
                ) : null}
            </SideRail>

            <Dialog open={changing} onOpenChange={setChanging}>
                <DialogContent className={dialogClass} showCloseButton={false}>
                    <form
                        onSubmit={(e) => {
                            e.preventDefault();
                            openCustom();
                        }}
                    >
                        <div className="flex flex-col gap-1 px-5 pt-[18px] pb-4">
                            <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('Open or close a port on :name', { name: machineName })}</DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                                {trans('ServerOS changes :backend’s rules, then reads them again to check the port changed.', { backend: String(firewall?.backend ?? '') })}
                            </DialogDescription>
                        </div>
                        <div className="flex flex-col gap-3 px-5 pb-5">
                            <div className="flex flex-wrap gap-1.5">
                                {(firewall?.presets ?? []).map((preset) => (
                                    <button
                                        key={preset.label}
                                        type="button"
                                        className={cn(
                                            'flex h-7 cursor-pointer items-center gap-1.5 rounded-[7px] border-[0.5px] px-2.5 text-[12.5px]/4 tracking-[-0.005em] focus-visible:outline-2 focus-visible:outline-(--ds-ring)',
                                            customPort === preset.port && customProto === preset.proto
                                                ? 'border-fg-tertiary bg-surface-hover text-fg-primary'
                                                : 'border-edge-card bg-surface-field text-fg-secondary shadow-field hover:text-fg-primary',
                                        )}
                                        onClick={() => {
                                            setCustomPort(preset.port);
                                            setCustomProto(preset.proto);
                                        }}
                                    >
                                        {preset.label}
                                        <span className="font-ui-mono text-fg-faint">{preset.port}</span>
                                    </button>
                                ))}
                            </div>
                            <div className="flex gap-2">
                                <label className="dash-field flex-1">
                                    <span className="sr-only">{trans('Port')}</span>
                                    <input
                                        value={customPort ?? ''}
                                        onChange={(e) => {
                                            const raw = e.target.value;
                                            const parsed = parseFloat(raw);
                                            setCustomPort(raw === '' || Number.isNaN(parsed) ? null : parsed);
                                        }}
                                        type="number"
                                        min="1"
                                        max="65535"
                                        placeholder={trans('Port, like 8080')}
                                        className="font-ui-mono tabular-nums"
                                    />
                                </label>
                                <SelectMenu
                                    value={customProto}
                                    onValueChange={setCustomProto}
                                    aria-label={trans('Protocol')}
                                    options={[
                                        { value: 'tcp', label: trans('tcp') },
                                        { value: 'udp', label: trans('udp') },
                                    ]}
                                    className="h-8 w-[96px] rounded-[7px] border-[0.5px] border-edge-card bg-surface-field pr-[9px] pl-2.5 text-[13px]/5 text-fg-primary shadow-field"
                                />
                            </div>
                        </div>
                        <div className={footerClass}>
                            <DashButton
                                label={trans('Close port')}
                                disabled={!customValid || busy !== null || !!firewall?.unavailable}
                                title={firewall?.unavailable ?? undefined}
                                onClick={closeCustom}
                            />
                            <DashButton type="submit" variant="primary" label={trans('Open port')} disabled={!customValid || busy !== null} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog
                open={closing !== null}
                onOpenChange={(value) => {
                    if (!value) setClosing(null);
                }}
            >
                <DialogContent className={dialogClass} showCloseButton={false}>
                    <div className="flex flex-col gap-1 px-5 pt-[18px] pb-4">
                        <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em] text-fg-primary">
                            {trans('Close :port/:proto on :machineName?', {
                                port: String(closing?.port ?? ''),
                                proto: String(closing?.proto ?? ''),
                                machineName,
                            })}
                        </DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                            {trans(
                                'Anything that reaches :value from outside this machine is cut off: other servers, your own computer, visitors. Programs on the machine itself can still connect.',
                                { value: closing?.what ?? closing?.process ?? 'it' },
                            )}
                        </DialogDescription>
                    </div>
                    <div className={footerClass}>
                        <DashButton label={trans('Cancel')} onClick={() => setClosing(null)} />
                        <DashButton variant="danger" label={trans('Close port')} onClick={confirmClose} />
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}
