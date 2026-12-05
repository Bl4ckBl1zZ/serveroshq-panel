/** resources/js/components/machines/server/ResizeDialog.vue */
import { useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { CloudServer, MachineCloudServer, Operation, ServerSize, ServerTypeOption, SizeLimits } from '@/ui/components/integrations/integrations';
import { money, sendJson, sizeLine, stopChangesIp } from '@/ui/components/integrations/integrations';
import OperationSteps from '@/ui/components/integrations/OperationSteps';
import ServerTypeList from '@/ui/components/integrations/ServerTypeList';
import SizeFields from '@/ui/components/integrations/SizeFields';
import { operationActive, useOperation } from '@/ui/components/integrations/useOperation';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import serverRoutes from '@/ui/routes/workspace/machines/server';
import type { Workspace } from '@/ui/types';

type Options = {
    server: CloudServer;
    current: ServerTypeOption | null;
    types: ServerTypeOption[];
    currency: string;
    needsPowerOff: boolean;
    busy: boolean;
    sizing?: 'types' | 'custom';
    limits?: SizeLimits;
};

type Props = {
    machine: { id: number; name: string };
    cloud: MachineCloudServer;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
};

export default function ResizeDialog({ machine, cloud, open = false, onOpenChange }: Props) {
    const page = usePage<{ workspace: Workspace }>();
    const args = {
        workspace: page.props.workspace.slug,
        machine: machine.id,
    };

    const [options, setOptions] = useState<Options | null>(null);
    const [loading, setLoading] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [picked, setPicked] = useState<string | null>(null);
    const [growDisk, setGrowDisk] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [size, setSize] = useState<ServerSize>({ cores: 1, memoryGb: 1, diskGb: 1 });
    const [restart, setRestart] = useState(true);
    const custom = cloud.rules.sizing === 'custom';

    const { operation, setOperation, follow } = useOperation(
        () => page.props.workspace.slug,
        cloud.operation?.kind === 'resize' && operationActive(cloud.operation) ? cloud.operation : null,
        () => router.reload({ only: ['cloudServer', 'machine'] }),
    );

    const chosen = options?.types.find((t) => t.name === picked) ?? null;
    const smaller = !!chosen && !!options?.current && chosen.cores * 1000 + chosen.memoryGb < options.current.cores * 1000 + options.current.memoryGb;
    const sizeChanged =
        !!options &&
        (size.cores !== options.server.cores || Math.abs(size.memoryGb - options.server.memoryGb) > 0.01 || size.diskGb > (options.limits?.minDiskGb ?? 0));
    const restartNeeded =
        !!options?.limits &&
        options.server.status === 'running' &&
        ((size.cores !== options.server.cores && !options.limits.liveCores) ||
            (Math.abs(size.memoryGb - options.server.memoryGb) > 0.01 && !options.limits.liveMemory));
    const canGrowDisk = cloud.rules.disk === 'optional' && !!chosen && !!options && chosen.diskGb > options.server.diskGb;

    const asked = useRef(0);

    async function load(): Promise<void> {
        const ticket = ++asked.current;
        setLoading(true);
        setLoadError('');
        const result = await sendJson<Options>('GET', onWorkspace(serverRoutes.types(args)).url);
        if (ticket !== asked.current) return;
        setLoading(false);
        if (!result.ok) {
            setLoadError(result.message || trans('The sizes couldn’t be loaded. Try again.'));

            return;
        }
        setOptions(result.data);
        setSize({
            cores: result.data.server.cores,
            memoryGb: result.data.server.memoryGb,
            diskGb: result.data.limits?.minDiskGb ?? result.data.server.diskGb,
        });
        setPicked(
            result.data.types.find((t) => result.data.current !== null && t.cores * 1000 + t.memoryGb > result.data.current.cores * 1000 + result.data.current.memoryGb)?.name ??
                result.data.types[0]?.name ??
                null,
        );
    }

    useWatch(open, (shown) => {
        if (!shown) {
            asked.current++;
            setLoading(false);

            return;
        }
        setError('');
        setErrors({});
        setGrowDisk(false);
        setRestart(true);
        if (!operationActive(operation)) {
            setOperation(null);
            void load();
        }
    });

    async function submit(): Promise<void> {
        if (custom ? !sizeChanged : !picked) return;
        setSaving(true);
        setError('');
        setErrors({});
        const result = await sendJson<{ operation: Operation }>(
            'POST',
            onWorkspace(serverRoutes.resize(args)).url,
            custom
                ? {
                      cores: size.cores,
                      memory_gb: size.memoryGb,
                      disk_gb: size.diskGb,
                      restart,
                  }
                : {
                      type: picked,
                      grow_disk: canGrowDisk && growDisk,
                  },
        );
        setSaving(false);
        if (!result.ok) {
            setErrors(result.errors);
            setError(result.errors.form ?? (custom && Object.keys(result.errors).length ? '' : result.message || trans('That didn’t work. Try again.')));

            return;
        }
        follow(result.data.operation);
        router.reload({ only: ['cloudServer'] });
    }

    const warning = (text: string) => (
        <p className="flex items-start gap-2.5 rounded-[8px] border-[0.5px] border-[rgba(245,168,51,0.22)] bg-[rgba(245,168,51,0.07)] px-3 py-2.5 text-[12px]/[18px] text-fg-secondary">
            <FilledIcon name="info-fill" size={14} className="mt-0.5 text-[#f5a833]" />
            <span>{text}</span>
        </p>
    );

    const busyNote = options?.busy ? (
        <p className="text-[12.5px]/[18px] text-status-pending">{trans('Something else is changing this server. Wait for it to finish.')}</p>
    ) : null;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                className="workspace-panel ds-modal flex max-h-[calc(100svh-2rem)] flex-col gap-0 overflow-hidden !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[520px]"
                showCloseButton={false}
            >
                <div className="flex items-start gap-3 pt-[18px] pr-4 pb-4 pl-5">
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('Resize :name', { name: machine.name })}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                            {operation
                                ? trans('You can close this. It keeps going, and shows on the machine page.')
                                : custom
                                  ? trans('Change its cores, memory and disk at :provider. Everything on it stays.', { provider: cloud.integration.name })
                                  : trans('Move it to another :provider server type. Its disk and everything on it stay.', { provider: cloud.integration.name })}
                        </DialogDescription>
                    </div>
                    <kbd className="flex h-5 items-center rounded-[5px] border-[0.5px] border-edge-strong px-1.5 font-ui text-[11px]/[14px] text-fg-muted">Esc</kbd>
                </div>

                {operation ? (
                    <div className="flex flex-col gap-4 px-5 pb-5">
                        <OperationSteps operation={operation} />
                        <div className="flex justify-end">
                            <DashButton label={trans('Close')} onClick={() => onOpenChange?.(false)} />
                        </div>
                    </div>
                ) : (
                    <form
                        className="flex min-h-0 flex-1 flex-col"
                        onSubmit={(e) => {
                            e.preventDefault();
                            void submit();
                        }}
                    >
                        <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 pb-[18px]">
                            {loading ? (
                                <p className="text-[13px]/5 text-fg-muted" role="status">
                                    {trans('Asking :provider which sizes fit…', {
                                        provider: cloud.integration.name,
                                    })}
                                </p>
                            ) : loadError ? (
                                <div className="flex flex-col items-start gap-3">
                                    <p className="text-[13px]/5 text-status-down" role="alert">
                                        {loadError}
                                    </p>
                                    <DashButton size="sm" label={trans('Try again')} onClick={load} />
                                </div>
                            ) : options && custom ? (
                                <>
                                    <div className="flex items-center gap-3 rounded-[10px] border-[0.5px] border-edge-card bg-surface-card px-3 py-2">
                                        <span className="flex min-w-0 flex-1 flex-col">
                                            <span className="text-[12px]/4 text-fg-muted">{trans('Now')}</span>
                                            <span className="text-[13px]/5 font-medium text-fg-primary">{sizeLine(options.server)}</span>
                                        </span>
                                    </div>
                                    <SizeFields
                                        value={size}
                                        onValueChange={setSize}
                                        maxCores={options.limits?.maxCores}
                                        maxMemoryGb={options.limits?.maxMemoryGb}
                                        minDiskGb={options.limits?.minDiskGb}
                                        errors={errors}
                                    />
                                    {restartNeeded ? (
                                        <label className="flex cursor-pointer items-start gap-2.5 text-[13px]/5">
                                            <span className="pt-[3px]">
                                                <DashCheckbox value={restart} onValueChange={setRestart} label={trans('Restart it now')} />
                                            </span>
                                            <span className="flex flex-col">
                                                <span className="text-fg-primary">{trans('Restart it now')}</span>
                                                <span className="text-[12px]/4 text-fg-muted">
                                                    {trans('Leave it off to keep it running. The new size then applies the next time it restarts.')}
                                                </span>
                                            </span>
                                        </label>
                                    ) : null}
                                    {warning(
                                        restartNeeded && restart
                                            ? trans(
                                                  ':provider changes cores, and memory without memory hotplug, only when a VM restarts. ServerOS restarts :name for you, so everything on it is down for a minute.',
                                                  {
                                                      name: machine.name,
                                                      provider: cloud.integration.name,
                                                  },
                                              )
                                            : restartNeeded
                                              ? trans('The new size is saved now and applies the next time :name restarts.', { name: machine.name })
                                              : trans(
                                                    ':provider makes this change without a restart. A bigger disk also needs its partition grown inside the system, which cloud images do on their next boot.',
                                                    {
                                                        provider: cloud.integration.name,
                                                    },
                                                ),
                                    )}
                                    {busyNote}
                                </>
                            ) : options ? (
                                <>
                                    {options.current ? (
                                        <div className="flex items-center gap-3 rounded-[10px] border-[0.5px] border-edge-card bg-surface-card px-3 py-2">
                                            <span className="flex min-w-0 flex-1 flex-col">
                                                <span className="text-[12px]/4 text-fg-muted">{trans('Now')}</span>
                                                <span className="text-[13px]/5 font-medium text-fg-primary">
                                                    {options.current.label} <span className="font-normal text-fg-tertiary">· {sizeLine(options.current)}</span>
                                                </span>
                                            </span>
                                            {options.current.monthly ? (
                                                <span className="text-[12.5px]/4 text-fg-tertiary tabular-nums">
                                                    {trans(':price a month', {
                                                        price: money(options.current.monthly, options.currency),
                                                    })}
                                                </span>
                                            ) : null}
                                        </div>
                                    ) : null}
                                    <ServerTypeList value={picked} onValueChange={setPicked} types={options.types} currency={options.currency} label={trans('New server type')} />
                                    {canGrowDisk ? (
                                        <label className="flex cursor-pointer items-start gap-2.5 text-[13px]/5">
                                            <span className="pt-[3px]">
                                                <DashCheckbox value={growDisk} onValueChange={setGrowDisk} label={trans('Grow the disk too')} />
                                            </span>
                                            <span className="flex flex-col">
                                                <span className="text-fg-primary">{trans('Grow the disk too')}</span>
                                                <span className="text-[12px]/4 text-fg-muted">
                                                    {trans(
                                                        'Gives it the new type’s disk for good, so it can’t move to a smaller type again. Leave it off to change only CPU and RAM.',
                                                    )}
                                                </span>
                                            </span>
                                        </label>
                                    ) : null}
                                    {warning(
                                        options.needsPowerOff
                                            ? trans(
                                                  ':name shuts down, changes type and starts again. That takes a few minutes, and everything on it is down meanwhile.',
                                                  { name: machine.name },
                                              )
                                            : trans(
                                                  ':provider moves :name to the new plan in place, disk included, and restarts it. Everything on it is down for a few minutes.',
                                                  {
                                                      name: machine.name,
                                                      provider: cloud.integration.name,
                                                  },
                                              ),
                                    )}
                                    {options.needsPowerOff && stopChangesIp(cloud) ? (
                                        <p className="text-[12px]/4 text-fg-muted">
                                            {trans(
                                                'It has no Elastic IP, so it comes back with a new public IP address. ServerOS keeps working with it, but DNS records and firewalls that use :ip need the new one.',
                                                { ip: cloud.server.ipv4 ?? '' },
                                            )}
                                        </p>
                                    ) : null}
                                    {!cloud.rules.down ? (
                                        <p className="text-[12px]/4 text-fg-muted">
                                            {trans(':provider only moves servers to bigger plans, so smaller ones aren’t listed.', { provider: cloud.integration.name })}
                                        </p>
                                    ) : null}
                                    {cloud.rules.disk === 'optional' && smaller && !growDisk ? (
                                        <p className="text-[12px]/4 text-fg-muted">{trans('Smaller types only work while the disk hasn’t been grown.')}</p>
                                    ) : null}
                                    {busyNote}
                                </>
                            ) : null}
                            {error ? (
                                <p className="text-[12.5px]/[18px] text-status-down" role="alert">
                                    {error}
                                </p>
                            ) : null}
                        </div>
                        <div className="flex shrink-0 items-center justify-end gap-2 border-t-[0.5px] border-edge bg-surface-card-footer py-3 pr-4 pl-5">
                            <DashButton label={trans('Cancel')} onClick={() => onOpenChange?.(false)} />
                            <DashButton
                                type="submit"
                                variant="primary"
                                label={chosen && !custom ? trans('Resize to :type', { type: chosen.label }) : trans('Resize')}
                                loading={saving}
                                disabled={(custom ? !sizeChanged : !chosen) || options?.busy}
                            />
                        </div>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    );
}
