/** resources/js/components/machines/TailnetTray.vue */
import { useEffect, useRef, useState } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashTray from '@/ui/components/dash/DashTray';
import OperationSteps from '@/ui/components/integrations/OperationSteps';
import TailnetCommands from '@/ui/components/integrations/TailnetCommands';
import type { MachineTailnet, TailnetChange } from '@/ui/components/integrations/tailscale';
import { changeActive, tailnetRequest } from '@/ui/components/integrations/tailscale';
import SettingsRow from '@/ui/components/machines/settings/SettingsRow';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { SelectMenu } from '@/ui/components/ui/select';
import { errorMessage } from '@/ui/lib/errors';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Link, router, usePage } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import integrationRoutes from '@/ui/routes/workspace/integrations';
import tailnetRoutes from '@/ui/routes/workspace/machines/tailnet';
import type { Workspace } from '@/ui/types';

type Props = {
    machineId: number;
    machineName: string;
    tailnet: MachineTailnet;
};

async function copy(text: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text);
        toast.success(trans('Copied.'));
    } catch {
        toast.error(trans('Couldn’t copy. Select it and copy it yourself.'));
    }
}

export default function TailnetTray({ machineId, machineName, tailnet }: Props) {
    const page = usePage<{ workspace: Workspace }>();
    const mounted = useMounted();

    // Vue: ref(props.tailnet) plus watch(() => props.tailnet, next => state = next).
    const [state, setStateValue] = useState<MachineTailnet>(tailnet);
    const [seenProp, setSeenProp] = useState(tailnet);
    if (tailnet !== seenProp) {
        setSeenProp(tailnet);
        setStateValue(tailnet);
    }
    const stateNow = useRef(state);
    function setState(next: MachineTailnet): void {
        stateNow.current = next;
        setStateValue(next);
    }
    useEffect(() => {
        stateNow.current = state;
    }, [state]);

    const args = {
        workspace: page.props.workspace.slug,
        machine: machineId,
    };
    const [accountId, setAccountId] = useState<number | null>(tailnet.accounts[0]?.id ?? null);
    const account = state.accounts.find((a) => a.id === accountId) ?? state.accounts[0] ?? null;
    const accountOptions = state.accounts.map((a) => ({ value: a.id, label: a.label }));
    const device = state.device;
    const change: TailnetChange | null = state.change;
    const busy = changeActive(change);
    const accountUrl = (() => {
        const id = device?.integration.id ?? account?.id;

        return id
            ? onWorkspace(
                  integrationRoutes.show({
                      workspace: page.props.workspace.slug,
                      integration: id,
                  }),
              ).url
            : null;
    })();
    const tagLine = (account?.tags ?? []).length ? (account?.tags ?? []).join(', ') : trans('no tags');
    const seen = (() => {
        if (!device) return '';
        if (device.online) return trans('Connected now');

        // Relative to the browser's clock, so only once it's there.
        return device.lastSeen ? trans('Last seen :when', { when: mounted ? timeAgo(device.lastSeen) : '' }) : trans('Not connected');
    })();
    const matched = (() => {
        const how = device?.linkedBy;
        if (!how) return '';

        return {
            joined: trans('Put on the tailnet by ServerOS'),
            address: trans('Matched by its address'),
            hostname: trans('Matched by its hostname'),
        }[how];
    })();
    const phaseLine = (() => {
        const phase = change?.phase;
        if (!busy || !phase) return null;

        return (
            (
                {
                    fetch: trans('Getting ready'),
                    env: trans('Writing its settings'),
                    build: trans('Pulling the Tailscale image and starting it'),
                    verify: trans('Checking it started'),
                } as Record<string, string>
            )[phase] ?? null
        );
    })();

    const [working, setWorkingState] = useState<'join' | 'leave' | 'commands' | null>(null);
    const workingNow = useRef<'join' | 'leave' | 'commands' | null>(null);
    function setWorking(value: 'join' | 'leave' | 'commands' | null): void {
        workingNow.current = value;
        setWorkingState(value);
    }
    const [error, setError] = useState<string | null>(null);
    const [commandsOpen, setCommandsOpen] = useState(false);
    const [commands, setCommands] = useState<string[]>([]);
    const [commandsExpire, setCommandsExpire] = useState<string | null>(null);
    const [commandsReason, setCommandsReason] = useState<string | null>(null);
    const [commandsKind, setCommandsKind] = useState<'join' | 'leave'>('join');
    const [confirming, setConfirming] = useState(false);

    const live = useRef({ machineName, slug: page.props.workspace.slug });
    useEffect(() => {
        live.current = { machineName, slug: page.props.workspace.slug };
    });

    function finished(done: TailnetChange | null): void {
        if (done?.state === 'done') {
            toast.success(
                done.kind === 'join'
                    ? trans(':name is on the tailnet as :address.', {
                          name: live.current.machineName,
                          address: done.result.address ?? done.result.name ?? '',
                      })
                    : trans(':name is off the tailnet.', {
                          name: live.current.machineName,
                      }),
            );
        }
        router.reload({ only: ['tailnet'] });
    }

    // Vue's follow(): while a change runs, ask for the tailnet every 3 seconds
    // (started on mount and whenever busy turns on, stopped on unmount).
    useEffect(() => {
        if (!busy) return;
        let stopped = false;
        let poll: ReturnType<typeof setTimeout> | undefined;
        const next = (): void => {
            poll = setTimeout(async () => {
                try {
                    const { body } = await tailnetRequest<{
                        tailnet: MachineTailnet | null;
                    }>(onWorkspace(tailnetRoutes.show({ workspace: live.current.slug, machine: machineId })).url, 'GET');
                    if (stopped) return;
                    const was = stateNow.current.change;
                    if (body.tailnet) setState(body.tailnet);
                    const now = stateNow.current.change;
                    if (was && changeActive(was) && !changeActive(now)) {
                        finished(now);

                        return;
                    }
                } catch {
                    // Try again on the next tick.
                }
                if (!stopped) next();
            }, 3000);
        };
        next();

        return () => {
            stopped = true;
            clearTimeout(poll);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [busy]);

    async function join(): Promise<void> {
        if (workingNow.current || !account) return;
        setWorking('join');
        setError(null);
        try {
            const { status, body } = await tailnetRequest<{
                tailnet?: MachineTailnet;
                error?: string;
                manual?: boolean;
            }>(onWorkspace(tailnetRoutes.store(args)).url, 'POST', {
                integration: account.id,
            });
            if (status === 409) {
                if (body.manual) {
                    await showCommands(body.error ?? null);
                } else {
                    setError(body.error ?? trans('That didn’t work. Try again.'));
                }

                return;
            }
            if (body.tailnet) setState(body.tailnet);
        } catch (e) {
            setError(errorMessage(e));
        } finally {
            setWorking(null);
        }
    }

    async function showCommands(reason: string | null = null): Promise<void> {
        if (!account) return;
        setWorking('commands');
        setError(null);
        try {
            const { status, body } = await tailnetRequest<{
                commands?: string[];
                expiresAt?: string | null;
                error?: string;
            }>(onWorkspace(tailnetRoutes.commands(args)).url, 'POST', {
                integration: account.id,
            });
            if (status === 409 || !body.commands) {
                setError(body.error ?? trans('That didn’t work. Try again.'));

                return;
            }
            setCommands(body.commands);
            setCommandsExpire(body.expiresAt ?? null);
            setCommandsReason(reason);
            setCommandsKind('join');
            setCommandsOpen(true);
            router.reload({ only: ['tailnet'] });
        } catch (e) {
            setError(errorMessage(e));
        } finally {
            setWorking(null);
        }
    }

    async function leave(): Promise<void> {
        if (workingNow.current || !device) return;
        setWorking('leave');
        setError(null);
        try {
            const { status, body } = await tailnetRequest<{
                tailnet?: MachineTailnet;
                commands?: string[] | null;
                error?: string;
            }>(onWorkspace(tailnetRoutes.destroy(args)).url, 'DELETE', {
                integration: device.integration.id,
            });
            if (status === 409) {
                setError(body.error ?? trans('That didn’t work. Try again.'));

                return;
            }
            setConfirming(false);
            if (body.tailnet) setState(body.tailnet);
            if (body.commands?.length) {
                setCommands(body.commands);
                setCommandsExpire(null);
                setCommandsReason(null);
                setCommandsKind('leave');
                setCommandsOpen(true);
                toast.success(
                    trans('Deleted :name from the tailnet.', {
                        name: machineName,
                    }),
                );
            }
        } catch (e) {
            setError(errorMessage(e));
        } finally {
            setWorking(null);
        }
    }

    return (
        <>
            <DashTray
                id="tailscale"
                panelClass="gap-1 px-[18px] pt-3 pb-1"
                title={trans('Tailscale')}
                meta={device?.integration.label ?? account?.label ?? null}
                icon={<BrandLogo name="tailscale" size={15} className="text-fg-muted" />}
                actions={
                    accountUrl ? (
                        <Link href={accountUrl} className="flex items-center gap-1 text-[12.5px]/4 text-fg-muted hover:text-fg-primary">
                            {trans('Account')}
                        </Link>
                    ) : undefined
                }
            >
                {change && (busy || change.state === 'failed') ? (
                    <div className="flex flex-col gap-2.5 border-b-[0.5px] border-edge-tabs py-3 last:border-b-0">
                        <OperationSteps operation={change} />
                        {phaseLine ? <p className="text-[12px]/4 text-fg-muted">{phaseLine}</p> : null}
                        {busy && change.manual ? (
                            <p className="text-[12px]/4 text-fg-muted">{trans('Waiting for :name to join with the commands. It’s linked as soon as it does.', { name: machineName })}</p>
                        ) : null}
                        {change.state === 'failed' && change.kind === 'join' ? (
                            <div className="flex flex-wrap gap-1.5">
                                {change.canRunCommands ? (
                                    <DashButton size="sm" icon="terminal-fill" label={trans('Show the commands')} loading={working === 'commands'} onClick={() => void showCommands(change.error)} />
                                ) : null}
                                {!state.blocked ? <DashButton size="sm" label={trans('Try again')} loading={working === 'join'} onClick={() => void join()} /> : null}
                            </div>
                        ) : null}
                    </div>
                ) : null}
                {change?.state === 'done' && change.result.cleanup ? (
                    <p className="border-b-[0.5px] border-edge-tabs py-3 text-[12.5px]/[18px] text-fg-tertiary">{change.result.cleanup}</p>
                ) : null}

                {device ? (
                    <>
                        <SettingsRow
                            labelSlot={
                                <>
                                    <span className="text-[13px]/5 tracking-[-0.005em] text-fg-primary">{trans('Tailnet name')}</span>
                                    <span className="truncate font-ui-mono text-[12px]/[18px] text-fg-tertiary">{device.name}</span>
                                </>
                            }
                        >
                            <DashButton size="sm" icon="copy" aria-label={trans('Copy the tailnet name')} onClick={() => void copy(device.name)} />
                        </SettingsRow>
                        <SettingsRow
                            labelSlot={
                                <>
                                    <span className="text-[13px]/5 tracking-[-0.005em] text-fg-primary">{trans('Tailnet address')}</span>
                                    <span className="truncate font-ui-mono text-[12px]/[18px] text-fg-tertiary">{device.addresses.join(', ') || trans('No address yet')}</span>
                                </>
                            }
                        >
                            {device.address ? <DashButton size="sm" icon="copy" aria-label={trans('Copy the address')} onClick={() => void copy(device.address!)} /> : null}
                        </SettingsRow>
                        <SettingsRow
                            label={seen}
                            hint={[
                                matched,
                                device.tags.length ? device.tags.join(', ') : null,
                                device.version
                                    ? trans('Tailscale :version', {
                                          version: device.version,
                                      })
                                    : null,
                            ]
                                .filter(Boolean)
                                .join(' · ')}
                        />
                        <SettingsRow
                            label={trans('Remove from tailnet')}
                            hint={
                                state.installed === 'serveros'
                                    ? trans('Logs it out, removes the Tailscale ServerOS installed and deletes the device.')
                                    : trans('Deletes the device from the tailnet. You get the command to log it out on the machine.')
                            }
                        >
                            <DashButton size="sm" className="text-status-down!" label={trans('Remove')} disabled={busy} onClick={() => setConfirming(true)} />
                        </SettingsRow>
                    </>
                ) : !busy ? (
                    <>
                        <SettingsRow
                            label={trans('Add to tailnet')}
                            hint={trans('Installs Tailscale on :name as :hostname with a one-off key, tagged :tags, so it gets an address only your tailnet can reach.', {
                                name: machineName,
                                hostname: state.hostname,
                                tags: tagLine,
                            })}
                        >
                            {accountOptions.length > 1 ? (
                                <SelectMenu value={accountId} onValueChange={(value: number) => setAccountId(value)} options={accountOptions} aria-label={trans('Tailnet')} className="w-44" />
                            ) : null}
                            {!state.blocked ? (
                                <DashButton size="sm" label={trans('Add to tailnet')} loading={working === 'join'} disabled={!account || account.failing} onClick={() => void join()} />
                            ) : (
                                <DashButton
                                    size="sm"
                                    icon="terminal-fill"
                                    label={trans('Show the commands')}
                                    loading={working === 'commands'}
                                    disabled={!account || account.failing}
                                    onClick={() => void showCommands(state.blocked)}
                                />
                            )}
                        </SettingsRow>
                        {state.blocked ? <SettingsRow label={trans('ServerOS can’t install it right now')} hint={state.blocked} /> : null}
                    </>
                ) : null}

                {error ? (
                    <p className="py-2.5 text-[12.5px]/[18px] text-status-down" role="alert">
                        {error}
                    </p>
                ) : null}
            </DashTray>

            <TailnetCommands
                open={commandsOpen}
                onOpenChange={setCommandsOpen}
                title={commandsKind === 'join' ? trans('Add :name to the tailnet yourself', { name: machineName }) : trans('Clean up :name', { name: machineName })}
                description={
                    commandsKind === 'join'
                        ? trans('Run these on :name as a user who can sudo. Tailscale’s install script works on most Linux distributions.', { name: machineName })
                        : trans('The device is off the tailnet. Run these on :name to log Tailscale out there too.', { name: machineName })
                }
                commands={commands}
                expiresAt={commandsExpire}
                reason={commandsReason}
            />

            <Dialog open={confirming} onOpenChange={setConfirming}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <div className="flex flex-col gap-1.5">
                        <DialogTitle>{trans('Take :name off the tailnet?', { name: machineName })}</DialogTitle>
                        <DialogDescription>
                            {trans('Anything that reaches it at :address stops working. Its public address and apps aren’t touched.', { address: device?.address ?? device?.name ?? '' })}
                        </DialogDescription>
                    </div>
                    {error ? (
                        <p className="text-[12.5px]/[18px] text-status-down" role="alert">
                            {error}
                        </p>
                    ) : null}
                    <div className="flex justify-end gap-2">
                        <DashButton label={trans('Cancel')} onClick={() => setConfirming(false)} />
                        <DashButton variant="danger" label={trans('Remove from tailnet')} loading={working === 'leave'} onClick={() => void leave()} />
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
