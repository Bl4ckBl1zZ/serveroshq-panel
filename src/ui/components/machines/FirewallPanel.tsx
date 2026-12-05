/** resources/js/components/machines/FirewallPanel.vue */
'use client';

import { LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { FirewallExposure, FirewallView } from '@/ui/components/machines/machines';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { SelectMenu } from '@/ui/components/ui/select';
import AppButton from '@/ui/components/workspace/AppButton';
import { describe, errorMessage, jobReason } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { SolarShieldAlert as ShieldAlert, SolarShieldCheck as ShieldCheck } from '@/ui/lib/solarIcons';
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
};

type Port = FirewallView['ports'][number];

function exposures(): Record<FirewallExposure | 'bound', { label: string; tone: string }> {
    return {
        open: { label: trans('Open to the internet'), tone: 'neutral' },
        restricted: { label: trans('Some addresses only'), tone: 'good' },
        blocked: { label: trans('Closed by the firewall'), tone: 'good' },
        docker: { label: trans('Published by Docker'), tone: 'warn' },
        unknown: { label: trans('May be open'), tone: 'warn' },
        bound: { label: trans('Listening publicly'), tone: 'neutral' },
    };
}

function exposure(port: Port): { label: string; tone: string } {
    const found = exposures()[port.exposure ?? 'bound'];
    const reachable = ['open', 'docker', 'unknown', null].includes(port.exposure);

    return port.what && reachable ? { ...found, tone: 'bad' } : found;
}

const toneClasses: Record<string, string> = {
    bad: 'border-(--ds-red)/30 bg-(--ds-red-bg) text-(--ds-red)',
    warn: 'border-(--ds-amber-border) bg-(--ds-amber-bg) text-(--ds-amber-strong)',
    good: 'border-(--ds-green-border) bg-(--ds-green-bg) text-(--ds-green-strong)',
    neutral: 'border-black/10 bg-(--ds-subtle) text-(--ds-text-muted) dark:border-white/10',
};

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

export default function FirewallPanel({ machineId, machineName, firewall, warnings, canManage, online }: Props) {
    const summary = (() => {
        const f = firewall;
        if (!f?.supported) return null;
        if (!f.installed || !f.active || f.backend === 'none') {
            return {
                safe: false,
                text: f.unavailable ?? trans('No firewall is on.'),
            };
        }
        if (f.defaultIncoming === null) {
            return {
                safe: false,
                text:
                    f.notes[0] ??
                    trans('Couldn’t read :backend’s rules.', {
                        backend: String(f.backend),
                    }),
            };
        }
        const blocks = f.defaultIncoming !== 'allow';

        return {
            safe: blocks,
            text: trans(
                f.backend === 'ufw'
                    ? blocks
                        ? ':backend is on and blocks incoming connections unless a rule says otherwise.'
                        : ':backend is on and allows incoming connections unless a rule says otherwise.'
                    : blocks
                      ? ':backend blocks incoming connections unless a rule says otherwise.'
                      : ':backend allows incoming connections unless a rule says otherwise.',
                { backend: String(f.backend ?? '') },
            ),
        };
    })();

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

    const [customPort, setCustomPort] = useState<number | null>(null);
    const [customProto, setCustomProto] = useState('tcp');
    const customValid = customPort !== null && Number.isInteger(customPort) && customPort >= 1 && customPort <= 65535;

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
        setClosing(candidate);
    }

    const [showRules, setShowRules] = useState(false);

    const SummaryIcon = summary?.safe ? ShieldCheck : ShieldAlert;

    return (
        <div className="space-y-3">
            {summary ? (
                <div className="ds-tile flex items-start gap-3 p-4 text-sm">
                    <SummaryIcon className={cn('mt-0.5 size-4 shrink-0', summary.safe ? 'text-(--ds-green)' : 'text-(--ds-amber-strong)')} />
                    <p>{summary.text}</p>
                </div>
            ) : firewall && !firewall.supported ? (
                <p className="ds-tile p-4 text-sm text-(--ds-text-muted)">
                    {trans(':unavailable Until then, every port listening publicly is shown as reachable.', { unavailable: String(firewall.unavailable ?? '') }) + ' '}
                </p>
            ) : null}

            <h2 className="pt-1 font-medium">{trans('Listening ports')}</h2>
            {firewall?.ports.length ? (
                <div className="ds-tile divide-y-2 divide-black/5 dark:divide-black/30">
                    {firewall.ports.map((port) => (
                        <div key={`${port.port}/${port.proto}`} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-4 py-3 text-sm">
                            <div className="min-w-0">
                                <p>
                                    <span className="font-ui-mono">
                                        {port.port}/{port.proto}
                                    </span>
                                    <span className="text-xs text-(--ds-text-muted)"> · {port.what ?? port.process ?? trans('Unknown process')}</span>
                                </p>
                                {port.because ? (
                                    <p className="mt-0.5 truncate text-xs text-(--ds-text-faint)" title={port.because}>
                                        {port.because}
                                    </p>
                                ) : null}
                            </div>
                            <div className="flex shrink-0 items-center gap-2">
                                <span className={cn('rounded-md border px-1.5 py-0.5 text-[11px]/4', toneClasses[exposure(port).tone])}>{exposure(port).label}</span>
                                {canChange ? (
                                    busy === `${port.port}/${port.proto}` ? (
                                        <LoaderCircle className="size-4 animate-spin text-(--ds-text-muted)" />
                                    ) : port.exposure === 'blocked' || port.exposure === 'restricted' ? (
                                        <AppButton size="xs" disabled={busy !== null} onClick={() => void change('open', port.port, port.proto)}>
                                            {trans('Open')}
                                        </AppButton>
                                    ) : port.exposure !== 'docker' ? (
                                        <AppButton
                                            size="xs"
                                            variant={port.what ? 'primary' : 'secondary'}
                                            disabled={busy !== null || closeRefusal(port) !== null}
                                            title={closeRefusal(port) ?? undefined}
                                            onClick={() => setClosing(port)}
                                        >
                                            {trans('Close')}
                                        </AppButton>
                                    ) : null
                                ) : null}
                            </div>
                        </div>
                    ))}
                </div>
            ) : (
                <p className="ds-tile p-5 text-sm text-(--ds-text-muted)">{' ' + trans('Nothing is listening beyond the machine itself.') + ' '}</p>
            )}

            {canChange ? (
                <div className="ds-tile flex flex-wrap items-center gap-2 p-4 text-sm">
                    <span className="mr-1 text-(--ds-text-muted)">{trans('Open')}</span>
                    {(firewall?.presets ?? []).map((preset) => (
                        <AppButton key={preset.label} size="xs" disabled={busy !== null} onClick={() => void change('open', preset.port, preset.proto)}>
                            {preset.label} ({preset.port})
                        </AppButton>
                    ))}
                    <span className="mx-1 h-4 w-px bg-black/10 dark:bg-white/10" />
                    <label className="sr-only" htmlFor="firewall-port">
                        {trans('Port')}
                    </label>
                    <input
                        id="firewall-port"
                        value={customPort ?? ''}
                        onChange={(e) => {
                            const raw = e.target.value;
                            const parsed = parseFloat(raw);
                            setCustomPort(raw === '' || Number.isNaN(parsed) ? null : parsed);
                        }}
                        type="number"
                        min="1"
                        max="65535"
                        placeholder={trans('Port')}
                        className="h-7 w-24 rounded-md border border-input bg-transparent px-2 text-[13px]/4 text-(--ds-text) shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
                    />
                    <label className="sr-only" htmlFor="firewall-proto">
                        {trans('Protocol')}
                    </label>
                    <SelectMenu
                        id="firewall-proto"
                        value={customProto}
                        onValueChange={setCustomProto}
                        options={[
                            { value: 'tcp', label: trans('tcp') },
                            { value: 'udp', label: trans('udp') },
                        ]}
                        className="h-7 rounded-md border border-input bg-transparent px-1.5 text-[13px]/4 text-(--ds-text) shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
                    />
                    <AppButton size="xs" disabled={!customValid || busy !== null} onClick={() => void change('open', customPort as number, customProto)}>
                        {trans('Open')}
                    </AppButton>
                    <AppButton size="xs" disabled={!customValid || busy !== null || !!firewall?.unavailable} title={firewall?.unavailable ?? undefined} onClick={closeCustom}>
                        {trans('Close')}
                    </AppButton>
                </div>
            ) : null}

            {firewall?.supported && firewall.rules.length ? (
                <div className="pt-1">
                    <button type="button" className="text-sm font-medium" aria-expanded={showRules} onClick={() => setShowRules(!showRules)}>
                        {trans(':value the firewall’s rules (:length)', {
                            value: showRules ? trans('Hide') : trans('Show'),
                            length: String(firewall.rules.length ?? ''),
                        }) + ' '}
                    </button>
                    {showRules ? (
                        <div className="ds-tile mt-2 divide-y-2 divide-black/5 dark:divide-black/30">
                            {firewall.rules.map((rule, index) => (
                                <div key={index} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-sm">
                                    <span className="font-ui-mono text-xs break-all">{rule.text}</span>
                                    <span className="flex shrink-0 items-center gap-2 text-xs text-(--ds-text-muted)">
                                        {rule.managed ? <span>{trans('Added by ServerOS')}</span> : null}
                                        {rule.ipv6 ? <span>{trans('IPv6 only')}</span> : null}
                                        {rule.opaque ? (
                                            <span
                                                title={trans(
                                                    'This rule depends on a network interface or another chain that ServerOS doesn’t check, so ServerOS can’t tell which connections it allows. ServerOS never changes it, and ports it could open show as “May be open”.',
                                                )}
                                            >
                                                {trans('Partly checked')}
                                            </span>
                                        ) : null}
                                        <span className={cn('rounded-md border px-1.5 py-0.5 text-[11px]/4', toneClasses[rule.verdict === 'allow' || rule.verdict === 'limit' ? 'neutral' : 'good'])}>
                                            {rule.verdict}
                                        </span>
                                    </span>
                                </div>
                            ))}
                        </div>
                    ) : null}
                </div>
            ) : null}

            {firewall?.unreadable ? (
                <p className={cn('text-xs', firewall.ports.some((p) => p.exposure === 'unknown') ? 'text-(--ds-amber-strong)' : 'text-(--ds-text-muted)')}>
                    {firewall.unreadable === 1
                        ? trans(
                              '1 rule depends on a network interface or another chain that ServerOS doesn’t check. Ports that rule could open show as “May be open”.',
                          )
                        : trans(
                              ':unreadable rules depend on a network interface or another chain that ServerOS doesn’t check. Ports those rules could open show as “May be open”.',
                              { unreadable: String(firewall.unreadable) },
                          )}
                </p>
            ) : null}
            {[...(firewall?.notes ?? []), ...warnings].map((note, index) => (
                <p key={index} className="text-xs text-(--ds-text-muted)">
                    {note}
                </p>
            ))}

            <Dialog
                open={closing !== null}
                onOpenChange={(value) => {
                    if (!value) setClosing(null);
                }}
            >
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>
                            {trans('Close :port/:proto on :machineName?', {
                                port: String(closing?.port ?? ''),
                                proto: String(closing?.proto ?? ''),
                                machineName,
                            })}
                        </DialogTitle>
                        <DialogDescription>
                            {' ' +
                                trans(
                                    'Anything that reaches :value from outside this machine is cut off: other servers, your own computer, visitors. Programs on the machine itself can still connect.',
                                    {
                                        value: closing?.what ?? closing?.process ?? 'it',
                                    },
                                ) +
                                ' '}
                        </DialogDescription>
                    </DialogHeader>
                    <div className="flex justify-end gap-2">
                        <AppButton onClick={() => setClosing(null)}>{trans('Cancel')}</AppButton>
                        <AppButton variant="danger" onClick={confirmClose}>
                            {trans('Close port')}
                        </AppButton>
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}
