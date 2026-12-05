/** resources/js/components/integrations/TailscaleDevices.vue */
import { Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import DashTray from '@/ui/components/dash/DashTray';
import FilterPills from '@/ui/components/dash/FilterPills';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import OperationSteps from '@/ui/components/integrations/OperationSteps';
import type { TailscaleAccount } from '@/ui/components/integrations/tailscale';
import { changeActive, tailnetRequest } from '@/ui/components/integrations/tailscale';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { errorMessage } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Link, router, usePage } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import tailnetRoutes from '@/ui/routes/workspace/integrations/tailnet';
import type { Workspace } from '@/ui/types';

type Props = {
    account: TailscaleAccount | undefined;
    integrationId: number;
    disabled?: boolean;
};

type Filter = 'all' | 'machines' | 'other';
type JoinResult = { machine: number; name: string; ok: boolean; error?: string };

const fieldClass =
    'h-8 w-full rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2.5 font-ui-mono text-[12.5px]/5 text-fg-primary shadow-field outline-none placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)]';

export default function TailscaleDevices({ account, integrationId, disabled = false }: Props) {
    const page = usePage<{ workspace: Workspace }>();
    const args = { workspace: page.props.workspace.slug, integration: integrationId };

    const [filter, setFilter] = useState<Filter>('all');
    const devices = account?.devices ?? [];
    const onServerOS = devices.filter((d) => d.machine);
    const shown = filter === 'machines' ? onServerOS : filter === 'other' ? devices.filter((d) => !d.machine) : devices;
    const pills = [
        { value: 'all' as const, label: trans('All'), count: devices.length },
        { value: 'machines' as const, label: trans('Machines'), count: onServerOS.length },
        { value: 'other' as const, label: trans('Other devices'), count: devices.length - onServerOS.length },
    ];
    const meta = account
        ? devices.length === 1
            ? trans('1 device, :machines on ServerOS', { machines: String(onServerOS.length) })
            : trans(':count devices, :machines on ServerOS', { count: String(devices.length), machines: String(onServerOS.length) })
        : null;
    const running = (account?.changes ?? []).filter((change) => changeActive(change));
    const failed = (account?.changes ?? []).filter((change) => change.state === 'failed');

    // Vue's follow(): reload every 4s while a change runs.
    const runningCount = running.length;
    useEffect(() => {
        if (runningCount === 0) return;
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const tick = (): void => {
            timer = setTimeout(() => {
                router.reload({
                    only: ['tailscale', 'usage', 'integration'],
                    onFinish: () => {
                        if (!stopped) tick();
                    },
                });
            }, 4000);
        };
        tick();
        return () => {
            stopped = true;
            clearTimeout(timer);
        };
    }, [runningCount]);

    const [adding, setAdding] = useState(false);
    const [picked, setPicked] = useState<number[]>([]);
    const [sending, setSending] = useState(false);
    const [addError, setAddError] = useState<string | null>(null);
    const [results, setResults] = useState<JoinResult[]>([]);

    useWatch(adding, (open) => {
        if (!open) return;
        setPicked([]);
        setResults([]);
        setAddError(null);
    });

    function toggle(id: number, on: boolean): void {
        setPicked((current) => (on ? [...new Set([...current, id])] : current.filter((value) => value !== id)));
    }

    async function add(): Promise<void> {
        if (sending || picked.length === 0) return;
        setSending(true);
        setAddError(null);
        try {
            const { body } = await tailnetRequest<{ results?: JoinResult[]; started?: number; message?: string }>(onWorkspace(tailnetRoutes.join(args)).url, 'POST', {
                machines: picked,
            });
            const list = body.results ?? [];
            setResults(list);
            if ((body.started ?? 0) > 0) {
                toast.success(body.started === 1 ? trans('Adding 1 machine to the tailnet.') : trans('Adding :count machines to the tailnet.', { count: String(body.started) }));
                router.reload({ only: ['tailscale', 'usage'] });
                if (list.every((result) => result.ok)) {
                    setAdding(false);
                }
            } else if (list.length === 0) {
                setAddError(body.message ?? trans('That didn’t work. Try again.'));
            }
        } catch (e) {
            setAddError(errorMessage(e));
        } finally {
            setSending(false);
        }
    }

    const tagsFromAccount = (account?.tags ?? []).join(', ');
    const [tags, setTags] = useState(tagsFromAccount);
    const [savingTags, setSavingTags] = useState(false);
    const [tagsError, setTagsError] = useState<string | null>(null);
    // Watch the joined string: every reload sends a new array with the same tags.
    useWatch(tagsFromAccount, setTags);

    async function saveTags(): Promise<void> {
        if (savingTags) return;
        setSavingTags(true);
        setTagsError(null);
        const list = tags
            .split(/[\s,]+/)
            .map((tag) => tag.trim())
            .filter(Boolean);
        try {
            const { status, body } = await tailnetRequest<{ tags?: string[]; errors?: Record<string, string[]>; message?: string }>(onWorkspace(tailnetRoutes.update(args)).url, 'PUT', {
                tags: list,
            });
            if (status >= 400) {
                setTagsError(Object.values(body.errors ?? {})[0]?.[0] ?? body.message ?? trans('That didn’t work. Try again.'));

                return;
            }
            toast.success(trans('Saved.'));
            router.reload({ only: ['tailscale', 'integration'] });
        } catch (e) {
            setTagsError(errorMessage(e));
        } finally {
            setSavingTags(false);
        }
    }

    return (
        <>
            <DashTray
                icon="globe-fill"
                title={trans('Devices')}
                meta={meta}
                panelClass="py-0.5"
                actions={
                    <>
                        {account && devices.length ? <FilterPills value={filter} onValueChange={setFilter} options={pills} label={trans('Show')} className="max-sm:hidden" /> : null}
                        <DashButton size="sm" icon={Plus} label={trans('Add machines')} disabled={!account || disabled} onClick={() => setAdding(true)} />
                    </>
                }
            >
                {account === undefined ? (
                    <div className="flex flex-col" role="status" aria-label={trans('Loading devices')}>
                        {[1, 2, 3].map((n) => (
                            <div key={n} className="flex items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-3 first:border-t-0">
                                <span className="h-3 w-28 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                                <span className="h-3 w-44 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                            </div>
                        ))}
                    </div>
                ) : (
                    <>
                        {account.error ? (
                            <p className="border-b-[0.5px] border-edge-tray-panel px-3.5 py-2.5 text-[12.5px]/[18px] text-status-down" role="alert">
                                {account.error} {trans('This is the list from the last time it worked.')}
                            </p>
                        ) : null}
                        {[...running, ...failed].map((change) => (
                            <div key={change.id} className="flex flex-col gap-2.5 border-b-[0.5px] border-edge-tray-panel px-3.5 py-3">
                                <div className="flex items-center gap-2.5">
                                    <Link href={workspacePath(`/machines/${change.machine.id}/settings`)} className="min-w-0 flex-1 truncate text-[13px]/5 font-medium text-fg-primary hover:underline">
                                        {change.kind === 'join' ? trans('Adding :name', { name: change.machine.name }) : trans('Taking :name off', { name: change.machine.name })}
                                    </Link>
                                    <StatusBadge status={change.state === 'failed' ? 'down' : 'deploying'} label={change.state === 'failed' ? trans('Failed') : trans('In progress')} />
                                </div>
                                <OperationSteps operation={change} />
                            </div>
                        ))}
                        {shown.length ? (
                            <ul className="flex flex-col">
                                {shown.map((device) => (
                                    <li key={device.id} className="flex min-w-0 items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 first:border-t-0">
                                        <span
                                            className={cn('size-1.5 shrink-0 rounded-full', device.online ? 'bg-status-live' : 'bg-status-stopped')}
                                            title={device.online ? trans('Connected') : trans('Not connected')}
                                        />
                                        <span className="sr-only">{device.online ? trans('Connected') : trans('Not connected')}</span>
                                        <span className="flex min-w-0 flex-1 flex-col">
                                            <span className="truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{device.hostname || device.name}</span>
                                            <span className="truncate text-[12px]/4 text-fg-muted" suppressHydrationWarning>
                                                {[
                                                    device.name,
                                                    device.os,
                                                    device.tags.join(', ') || null,
                                                    device.online ? null : device.lastSeen ? trans('seen :when', { when: timeAgo(device.lastSeen) }) : null,
                                                ]
                                                    .filter(Boolean)
                                                    .join(' · ')}
                                            </span>
                                        </span>
                                        <span className="w-[132px] shrink-0 truncate font-ui-mono text-[11.5px]/4 text-fg-tertiary max-md:hidden">{device.address ?? '–'}</span>
                                        <span className="flex w-[150px] shrink-0 justify-end max-sm:w-auto">
                                            {device.machine ? (
                                                <Link
                                                    href={workspacePath(device.machine.href)}
                                                    className="flex max-w-full items-center gap-1.5 rounded-[6px] px-1.5 py-0.5 text-[13px]/5 text-fg-secondary hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)"
                                                    title={trans('This is :machine', { machine: device.machine.name })}
                                                >
                                                    <FilledIcon name="machines-fill" size={14} className="text-fg-muted" />
                                                    <span className="truncate">{device.machine.name}</span>
                                                    <FilledIcon name="chevron-right" size={13} className="text-fg-muted" />
                                                </Link>
                                            ) : (
                                                <span className="text-[12px]/4 text-fg-muted">{device.external ? trans('Shared with you') : trans('Not in ServerOS')}</span>
                                            )}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <div className="flex flex-col items-start gap-2 px-3.5 py-3">
                                <p className="text-[13px]/5 text-fg-muted">{devices.length ? trans('Nothing here with this filter.') : trans('No devices on this tailnet yet.')}</p>
                            </div>
                        )}
                    </>
                )}
            </DashTray>

            {account ? (
                <DashTray icon="key-fill" title={trans('Adding machines')} panelClass="gap-2.5 px-[18px] py-3.5">
                    <form
                        className="flex flex-col gap-1.5"
                        onSubmit={(e) => {
                            e.preventDefault();
                            void saveTags();
                        }}
                    >
                        <label htmlFor="tailscale-tags" className="text-[12.5px]/4 text-fg-tertiary">
                            {trans('Tags for new machines')}
                        </label>
                        <div className="flex gap-2">
                            <input
                                id="tailscale-tags"
                                value={tags}
                                onChange={(e) => setTags(e.target.value)}
                                type="text"
                                autoComplete="off"
                                spellCheck="false"
                                placeholder="tag:serveros"
                                className={fieldClass}
                                aria-invalid={!!tagsError}
                            />
                            <DashButton type="submit" label={trans('Save')} loading={savingTags} />
                        </div>
                        {tagsError ? (
                            <span className="text-[12px]/4 text-status-down" role="alert">
                                {tagsError}
                            </span>
                        ) : null}
                        <span className="text-[12px]/4 text-fg-muted">
                            {trans(
                                'Each one-off key gets these tags, so the machines it adds are owned by the tags instead of a person and don’t expire. Each tag must be in tagOwners in your tailnet’s access controls.',
                            )}
                        </span>
                    </form>
                </DashTray>
            ) : null}

            <Dialog open={adding} onOpenChange={setAdding}>
                <DialogContent className="workspace-panel ds-modal gap-0 !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[480px]">
                    <form
                        className="flex flex-col"
                        onSubmit={(e) => {
                            e.preventDefault();
                            void add();
                        }}
                    >
                        <div className="flex flex-col gap-0.5 px-5 pt-[18px] pb-4">
                            <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em]">{trans('Add machines to the tailnet')}</DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                                {trans('ServerOS installs Tailscale on each one with a one-off key that runs out in minutes, then links the device that turns up.')}
                            </DialogDescription>
                        </div>
                        {account?.machines.length ? (
                            <ul className="mx-5 mb-4 flex max-h-[320px] flex-col overflow-y-auto rounded-[10px] border-[0.5px] border-edge-tray-panel bg-surface-tray-panel">
                                {account.machines.map((machine) => (
                                    <li key={machine.id} className="group/row flex items-start gap-3 border-t-[0.5px] border-edge-tray-panel px-3 py-2.5 first:border-t-0">
                                        <DashCheckbox
                                            className={cn('mt-0.5', machine.blocked && 'pointer-events-none opacity-40')}
                                            value={picked.includes(machine.id)}
                                            label={machine.name}
                                            disabled={machine.blocked !== null}
                                            onValueChange={(on) => {
                                                if (machine.blocked === null) toggle(machine.id, on);
                                            }}
                                        />
                                        <span className="flex min-w-0 flex-1 flex-col">
                                            <span className={cn('truncate text-[13px]/5 text-fg-primary', machine.blocked && 'opacity-60')}>{machine.name}</span>
                                            {machine.blocked ? (
                                                <span className="text-[12px]/4 text-fg-muted">
                                                    {machine.blocked} {trans('Its settings page has the commands to run instead.')}
                                                </span>
                                            ) : null}
                                            {results
                                                .filter((r) => r.machine === machine.id && !r.ok)
                                                .map((result) => (
                                                    <span key={result.machine} className="text-[12px]/4 text-status-down" role="alert">
                                                        {result.error}
                                                    </span>
                                                ))}
                                        </span>
                                    </li>
                                ))}
                            </ul>
                        ) : (
                            <p className="px-5 pb-4 text-[13px]/5 text-fg-muted">{trans('Every machine is on this tailnet already.')}</p>
                        )}
                        {addError ? (
                            <p className="px-5 pb-3 text-[12.5px]/[18px] text-status-down" role="alert">
                                {addError}
                            </p>
                        ) : null}
                        <div className="flex justify-end gap-2 border-t-[0.5px] border-edge bg-surface-card-footer py-3 pr-4 pl-5">
                            <DashButton label={trans('Cancel')} onClick={() => setAdding(false)} />
                            <DashButton
                                type="submit"
                                variant="primary"
                                label={picked.length > 1 ? trans('Add :count machines', { count: String(picked.length) }) : trans('Add to tailnet')}
                                loading={sending}
                                disabled={picked.length === 0}
                            />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </>
    );
}
