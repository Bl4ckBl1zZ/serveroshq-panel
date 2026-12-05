/** resources/js/components/machines/settings/SettingsRail.vue */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import ClearDataDialog from '@/ui/components/machines/ClearDataDialog';
import type { DataKind } from '@/ui/components/machines/ClearDataDialog';
import type { Machine } from '@/ui/components/machines/machines';
import FieldSelect from '@/ui/components/machines/settings/FieldSelect';
import type { FieldOption } from '@/ui/components/machines/settings/FieldSelect';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { trans } from '@/ui/lib/i18n';
import { Link, router } from '@/ui/lib/inertia';
import { fieldLabel } from '@/ui/lib/machinePolicies';
import type { MachinePolicy, PolicyChoice, PolicyRule } from '@/ui/lib/machinePolicies';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import machinesRoutes from '@/ui/routes/workspace/machines';
import policyRoutes from '@/ui/routes/workspace/machines/policy';
import settingsRoutes from '@/ui/routes/workspace/settings';

export type PolicyProps = {
    current: MachinePolicy;
    from: 'machine' | 'rule' | 'default';
    rule: PolicyRule | null;
    choice: number | null;
    options: PolicyChoice[];
    pending: boolean;
    supported: boolean;
    since: string;
    daemon: {
        version: string | null;
        available: string | null;
        notesUrl: string | null;
        compareUrl: string | null;
        pinned: string | null;
        online: boolean;
    };
};

export type CollectedData = {
    logs: { lines: number | null; since: string | null; unavailable: boolean };
    metrics: { readings: number; since: string | null };
    services: { discovered: number; kept: number; scannedAt: string | null };
    status: {
        state: 'queued' | 'running' | 'done' | 'failed';
        kinds: DataKind[];
        counts: Partial<Record<DataKind, number>>;
        at: string;
    } | null;
};

type Props = {
    machine: Machine;
    workspaceSlug: string;
    workspaceName: string;
    policy: PolicyProps;
    statusPage: { live: boolean; public: boolean };
    planAllows: boolean;
    collectedData?: CollectedData;
    canManage: boolean;
    onStatus?: () => void;
    onCleared?: () => void;
};

function compact(n: number): string {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
    if (n >= 10_000) return `${Math.round(n / 1_000)}K`;

    return n.toLocaleString();
}

const dataKinds: DataKind[] = ['logs', 'metrics', 'services'];

const sectionTitle = 'text-[13px]/5 font-medium tracking-[-0.005em] text-fg-primary';
const rowLabel = 'min-w-0 flex-1 text-[13px]/5 tracking-[-0.005em] text-fg-muted';

export default function SettingsRail({ machine, workspaceSlug, workspaceName, policy, statusPage, planAllows, collectedData, canManage, onStatus, onCleared }: Props) {
    const args = {
        workspace: workspaceSlug,
        machine: machine.id!,
    };

    const connection = ((): { dot: string; label: string } => {
        const seen = machine.lastSeen ?? null;
        switch (machine.connection) {
            case 'online':
                return { dot: 'bg-status-live', label: seen ?? trans('Now') };
            case 'degraded':
                return { dot: 'bg-status-pending', label: seen ?? trans('Delayed') };
            case 'connecting':
                return { dot: 'bg-status-deploying', label: trans('Not connected yet') };
            case 'demo':
                return { dot: 'bg-fg-faint', label: trans('No daemon') };
            default:
                return { dot: 'bg-status-down', label: seen ?? trans('Offline') };
        }
    })();

    const [policyBusy, setPolicyBusy] = useState(false);
    const [policyError, setPolicyError] = useState<string | null>(null);

    const defaultName = policy.options.find((option) => option.isDefault)?.name ?? '';

    const policyOptions: FieldOption<number | null>[] = [
        {
            value: null,
            label:
                policy.from === 'rule'
                    ? trans('Follow its tags or details, :name', {
                          name: policy.current.name,
                      })
                    : policy.from === 'default'
                      ? trans('Follow the default, :name', {
                            name: defaultName,
                        })
                      : trans('Follow its tags or details, else the default'),
        },
        ...policy.options.map((option) => ({
            value: option.id,
            label: option.name,
            separated: false,
        })),
    ];

    const policyFollows = (() => {
        const name = policy.current.name;
        if (policy.from === 'machine') {
            return trans('Follows :name, picked for this machine.', { name });
        }
        if (policy.from === 'rule' && policy.rule) {
            if (policy.rule.field === 'tag') {
                return trans('Follows :name, by its tag :tag.', {
                    name,
                    tag: policy.rule.value,
                });
            }

            return trans('Follows :name, because its :field is :value.', {
                name,
                field: fieldLabel(policy.rule.field).toLowerCase(),
                value: policy.rule.value,
            });
        }

        return trans('Follows :name, the default policy.', { name });
    })();

    function choosePolicy(value: number | null): void {
        router.put(
            onWorkspace(policyRoutes.update(args)).url,
            { policy: value },
            {
                preserveScroll: true,
                preserveState: true,
                onStart: () => {
                    setPolicyBusy(true);
                    setPolicyError(null);
                },
                onFinish: () => setPolicyBusy(false),
                onError: (bag) => setPolicyError(bag.policy ?? null),
            },
        );
    }

    const policiesUrl = onWorkspace(settingsRoutes.machinePolicies(workspaceSlug)).url;

    const [updateBusy, setUpdateBusy] = useState(false);
    const [updateError, setUpdateError] = useState<string | null>(null);

    function installUpdate(): void {
        router.post(
            onWorkspace(machinesRoutes.daemonUpdate(args)).url,
            {},
            {
                preserveScroll: true,
                preserveState: true,
                onStart: () => {
                    setUpdateBusy(true);
                    setUpdateError(null);
                },
                onFinish: () => setUpdateBusy(false),
                onError: (bag) => setUpdateError(bag.update ?? null),
            },
        );
    }

    const updateTitle = (() => {
        const version = (policy.daemon.available ?? '').replace(/^v/, '');

        return policy.daemon.pinned ? trans('Its policy keeps it on :version', { version }) : trans(':version is out', { version });
    })();

    const releaseUrl = policy.daemon.notesUrl ?? policy.daemon.compareUrl;

    const updateMode =
        policy.current.updates === 'pinned'
            ? trans('Stays on :version, even when a newer one is out.', {
                  version: policy.daemon.pinned ?? '',
              })
            : policy.current.updates === 'approve'
              ? trans('Updates wait for you to install them.')
              : null;

    const collected = ((): { title: string; detail: string } | null => {
        const data = collectedData;
        if (!data) return null;
        const lines = data.logs.lines ?? 0;
        const readings = data.metrics.readings;
        const found = data.services.discovered;
        const title = data.logs.unavailable ? trans('Logs aren’t answering') : lines ? trans(':count log lines', { count: compact(lines) }) : trans('No log lines');
        const detail = [
            readings ? trans(':count readings', { count: compact(readings) }) : trans('No usage history'),
            found === 1 ? trans('1 found service') : trans(':count found services', { count: String(found) }),
        ].join(' · ');

        return { title, detail };
    })();

    const dataSizes = ((): Partial<Record<DataKind, string>> | undefined => {
        const data = collectedData;
        if (!data) return undefined;

        return {
            logs: data.logs.unavailable
                ? trans('Not answering right now')
                : trans(':count lines', {
                      count: compact(data.logs.lines ?? 0),
                  }),
            metrics: trans(':count readings', {
                count: compact(data.metrics.readings),
            }),
            services: String(data.services.discovered),
        };
    })();

    const empty = (() => {
        const data = collectedData;
        if (!data) return true;

        return !data.logs.lines && !data.logs.unavailable && !data.metrics.readings && !data.services.discovered;
    })();

    const clearing = ['queued', 'running'].includes(collectedData?.status?.state ?? '');

    const clearStatus = ((): string | null => {
        const status = collectedData?.status;
        if (!status) return null;
        if (status.state === 'queued' || status.state === 'running') {
            return trans('Clearing in the background. You can leave this page.');
        }
        if (status.state === 'failed') {
            return trans('The last clear didn’t finish. Try again.');
        }

        return null;
    })();

    const [clearOpen, setClearOpen] = useState(false);

    const [removing, setRemoving] = useState(false);
    const [confirmation, setConfirmation] = useState('');
    const [deleting, setDeleting] = useState(false);

    // Vue's watch(removing): closing the dialog empties the confirmation.
    function setRemovingOpen(open: boolean): void {
        setRemoving(open);
        if (!open) setConfirmation('');
    }

    function removeMachine(): void {
        if (confirmation !== machine.name) return;
        router.delete(onWorkspace(machinesRoutes.destroy(args)).url, {
            onStart: () => setDeleting(true),
            onFinish: () => setDeleting(false),
        });
    }

    return (
        <>
            <aside className="flex w-full shrink-0 flex-col gap-[22px] border-edge-tabs p-5 max-xl:border-t-[0.5px] xl:w-[316px] xl:border-l-[0.5px]">
                <section className="flex flex-col gap-2.5" aria-label={trans('Daemon')}>
                    <h2 className={sectionTitle}>{trans('Daemon')}</h2>
                    <div className="flex items-center gap-2">
                        <span className={rowLabel}>{trans('Version')}</span>
                        <span className="font-ui-mono text-[12px]/5 whitespace-nowrap text-fg-secondary">{machine.daemonVersion ? `serverosd ${machine.daemonVersion}` : '–'}</span>
                    </div>
                    <div className="flex items-center gap-2">
                        <span className={rowLabel}>{trans('Connection')}</span>
                        <span className={cn('size-1.5 shrink-0 rounded-full', connection.dot)} aria-hidden="true" />
                        <span className="text-[13px]/5 tracking-[-0.005em] whitespace-nowrap text-fg-secondary">{connection.label}</span>
                    </div>
                    <div className="flex items-center gap-2" title={policyFollows}>
                        <span className={rowLabel}>{trans('Policy')}</span>
                        {canManage && machine.id ? (
                            <FieldSelect tone="plain" value={policy.choice} options={policyOptions} display={policy.current.name} label={trans('Policy')} disabled={policyBusy} onValueChange={choosePolicy} />
                        ) : (
                            <span className="text-[13px]/5 tracking-[-0.005em] whitespace-nowrap text-fg-secondary">{policy.current.name}</span>
                        )}
                    </div>
                    {policy.pending ? <p className="text-[12px]/4 text-status-pending">{trans('It hasn’t reached the machine yet: it’s sent when the machine is next online.')}</p> : null}
                    {!policy.supported && policy.daemon.version ? (
                        <p className="text-[12px]/4 text-fg-muted">
                            {trans(
                                'Its daemon is older than :version, so it can’t turn discovery or logs off at the source, or wait for update approval, yet. It updates itself. Logs the policy turns off are still dropped as they arrive.',
                                { version: policy.since },
                            )}
                        </p>
                    ) : null}
                    {updateMode ? <p className="text-[12px]/4 text-fg-muted">{updateMode}</p> : null}
                    {policyError ? (
                        <p className="text-[12px]/4 text-status-down" role="alert">
                            {policyError}
                        </p>
                    ) : null}

                    {policy.daemon.available && policy.daemon.version ? (
                        <div className="flex flex-col gap-1.5 rounded-[8px] border-[0.5px] border-edge-control bg-surface-hover py-2.5 pr-2 pl-3">
                            <div className="flex items-center gap-2.5">
                                <div className="flex min-w-0 flex-1 flex-col">
                                    <span className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary">{updateTitle}</span>
                                    {releaseUrl ? (
                                        <a
                                            href={releaseUrl}
                                            target="_blank"
                                            rel="noopener"
                                            className="w-fit text-[12px]/4 tracking-[-0.005em] text-fg-muted underline underline-offset-2 hover:text-fg-secondary"
                                        >
                                            {trans('What’s in it')}
                                        </a>
                                    ) : null}
                                </div>
                                {canManage ? (
                                    <DashButton
                                        size="sm"
                                        label={trans('Install')}
                                        loading={updateBusy}
                                        disabled={!policy.daemon.online}
                                        title={policy.daemon.online ? undefined : trans('Once it’s online')}
                                        onClick={installUpdate}
                                    />
                                ) : null}
                            </div>
                            {updateError ? (
                                <p className="text-[12px]/4 text-status-down" role="alert">
                                    {updateError}
                                </p>
                            ) : null}
                        </div>
                    ) : null}

                    <Link href={policiesUrl} className="w-fit text-[13px]/5 tracking-[-0.005em] text-fg-secondary underline underline-offset-2 hover:text-fg-primary">
                        {trans('Edit policies')}
                    </Link>
                </section>

                <section className="flex flex-col gap-2.5" aria-label={trans('Status page')}>
                    <h2 className={sectionTitle}>{trans('Status page')}</h2>
                    <button
                        type="button"
                        className="flex w-full cursor-pointer items-center gap-2.5 rounded-[8px] bg-surface-hover py-2 pr-2 pl-2.5 text-left hover:bg-surface-raised focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                        onClick={() => onStatus?.()}
                    >
                        <FilledIcon name="monitors-fill" size={15} className="text-fg-muted" />
                        <span className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary">
                                {!statusPage.live ? trans('Off') : statusPage.public ? trans('Live') : trans('Live for members')}
                            </span>
                            <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                                {planAllows
                                    ? trans('A public page for :name’s uptime', {
                                          name: machine.name,
                                      })
                                    : trans('Not on this workspace’s plan')}
                            </span>
                        </span>
                        <FilledIcon name="chevron-right" size={14} className="text-fg-muted" />
                    </button>
                </section>

                {canManage && machine.id ? (
                    <section className="flex flex-col gap-2.5" aria-label={trans('Collected data')}>
                        <h2 className={sectionTitle}>{trans('Collected data')}</h2>
                        <div className="flex items-center gap-2.5">
                            <div className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary">{collected?.title ?? trans('Counting…')}</span>
                                <span className="text-[12px]/4 tracking-[-0.005em] text-fg-muted">{collected?.detail ?? trans('Metrics, logs and history')}</span>
                            </div>
                            <DashButton size="sm" label={trans('Clear')} disabled={!collectedData || clearing || empty} onClick={() => setClearOpen(true)} />
                        </div>
                        {clearStatus ? (
                            <p className="text-[12px]/4 text-fg-muted" role="status">
                                {clearStatus}
                            </p>
                        ) : null}
                    </section>
                ) : null}

                {canManage && machine.id ? (
                    <section className="flex flex-col gap-2.5" aria-label={trans('Remove machine')}>
                        <h2 className={sectionTitle}>{trans('Remove machine')}</h2>
                        <div className="flex items-center gap-2.5">
                            <p className="min-w-0 flex-1 text-[12px]/4 tracking-[-0.005em] text-fg-muted">
                                {trans('Takes it out of :workspace. The server keeps running.', {
                                    workspace: workspaceName,
                                })}
                            </p>
                            <DashButton size="sm" className="text-status-down!" label={trans('Remove')} onClick={() => setRemovingOpen(true)} />
                        </div>
                    </section>
                ) : null}
            </aside>

            {machine.id ? (
                <ClearDataDialog
                    open={clearOpen}
                    onOpenChange={setClearOpen}
                    machines={[{ id: machine.id, name: machine.name }]}
                    kinds={dataKinds}
                    sizes={dataSizes}
                    onDone={() => onCleared?.()}
                />
            ) : null}

            <Dialog open={removing} onOpenChange={setRemovingOpen}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{trans('Remove :name?', { name: machine.name })}</DialogTitle>
                        <DialogDescription>
                            {trans('It leaves :workspace with its deploy history and status page. The server keeps running, and nothing on it is touched.', { workspace: workspaceName })}
                        </DialogDescription>
                    </DialogHeader>
                    <form
                        className="flex flex-col gap-4"
                        onSubmit={(event) => {
                            event.preventDefault();
                            removeMachine();
                        }}
                    >
                        <div className="grid gap-2">
                            <label htmlFor="remove-machine" className="text-[13px]/5">
                                {' ' + trans('Type') + ' '}
                                <span className="font-ui-mono text-fg-primary">{machine.name}</span>
                                {' ' + trans('to confirm.') + ' '}
                            </label>
                            <div className="dash-field font-ui-mono">
                                <input id="remove-machine" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} autoComplete="off" spellCheck={false} />
                            </div>
                        </div>
                        <div className="flex justify-end gap-2">
                            <DashButton label={trans('Cancel')} onClick={() => setRemovingOpen(false)} />
                            <DashButton type="submit" variant="danger" label={trans('Remove machine')} loading={deleting} disabled={confirmation !== machine.name} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </>
    );
}
