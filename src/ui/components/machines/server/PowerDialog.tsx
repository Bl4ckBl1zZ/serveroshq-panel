/** resources/js/components/machines/server/PowerDialog.vue */
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { MachineCloudServer, Operation } from '@/ui/components/integrations/integrations';
import { sendJson, stopChangesIp } from '@/ui/components/integrations/integrations';
import OperationSteps from '@/ui/components/integrations/OperationSteps';
import { operationActive, useOperation } from '@/ui/components/integrations/useOperation';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { suspectLostReply, watchForRestart } from '@/ui/composables/usePanelRestart';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import serverRoutes from '@/ui/routes/workspace/machines/server';
import type { Workspace } from '@/ui/types';

type Props = {
    machine: { id: number; name: string };
    cloud: MachineCloudServer;
    kind: 'reboot' | 'power_cycle';
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
};

export default function PowerDialog({ machine, cloud, kind, open = false, onOpenChange }: Props) {
    const page = usePage<{ workspace: Workspace }>();
    const [sending, setSending] = useState(false);
    const [error, setError] = useState('');

    const { operation, setOperation, follow } = useOperation(
        () => page.props.workspace.slug,
        cloud.operation?.kind === 'power_cycle' && operationActive(cloud.operation) ? cloud.operation : null,
        () => router.reload({ only: ['cloudServer', 'machine', 'live'] }),
    );

    useWatch(open, (shown) => {
        if (!shown) return;
        setError('');
        if (!operationActive(operation)) setOperation(null);
    });

    const hard = kind === 'power_cycle';
    const following = hard && operation !== null;
    const ipChanges = hard && !!cloud.rules.powerCycleSteps && stopChangesIp(cloud);

    async function confirm(): Promise<void> {
        setSending(true);
        setError('');
        const args = { workspace: page.props.workspace.slug, machine: machine.id };
        const route = hard ? serverRoutes.powerCycle(args) : serverRoutes.reboot(args);
        const result = await sendJson<{
            message: string;
            operation?: Operation | null;
        }>('POST', onWorkspace(route).url);
        setSending(false);
        if (!result.ok) {
            // The machine may host the panel and have gone down before the reply got out.
            suspectLostReply(result.status);
            setError(result.message || trans('That didn’t work. Try again.'));

            return;
        }
        watchForRestart();
        toast.success(result.data.message);
        if (result.data.operation) {
            follow(result.data.operation);
            router.reload({ only: ['cloudServer'] });

            return;
        }
        onOpenChange?.(false);
        router.reload({ only: ['machine', 'live'] });
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{hard ? trans('Power cycle :name?', { name: machine.name }) : trans('Restart :name?', { name: machine.name })}</DialogTitle>
                    <DialogDescription>
                        {following
                            ? trans('You can close this. It keeps going, and shows on the machine page.')
                            : hard && cloud.rules.powerCycleSteps
                              ? trans(
                                    ':provider turns it off straight away, like pulling the plug, and starts it again once it’s off. Use it when it’s stuck. Anything not yet written to disk is lost.',
                                    { provider: cloud.integration.name },
                                )
                              : hard
                                ? trans(
                                      ':provider cuts its power and starts it again, like pulling the plug. Use it when it’s stuck. Anything not yet written to disk is lost.',
                                      { provider: cloud.integration.name },
                                  )
                                : cloud.rules.gracefulRestart
                                  ? trans(
                                        ':provider asks its system to restart, like pressing the power button once. It works even when the daemon is offline.',
                                        { provider: cloud.integration.name },
                                    )
                                  : trans(
                                        ':provider restarts it straight away, like pressing the reset button. It works even when the daemon is offline. Anything not yet written to disk is lost.',
                                        { provider: cloud.integration.name },
                                    )}
                    </DialogDescription>
                </DialogHeader>
                {following && operation ? (
                    <>
                        <OperationSteps operation={operation} />
                        <div className="flex justify-end">
                            <DashButton label={trans('Close')} onClick={() => onOpenChange?.(false)} />
                        </div>
                    </>
                ) : (
                    <>
                        {ipChanges ? (
                            <p className="flex items-start gap-2.5 rounded-[8px] border-[0.5px] border-[rgba(245,168,51,0.22)] bg-[rgba(245,168,51,0.07)] px-3 py-2.5 text-[12px]/[18px] text-fg-secondary">
                                <FilledIcon name="info-fill" size={14} className="mt-0.5 text-[#f5a833]" />
                                <span>
                                    {trans(
                                        'It has no Elastic IP, so it comes back with a new public IP address. ServerOS keeps working with it, but DNS records and firewalls that use :ip need the new one.',
                                        { ip: cloud.server.ipv4 ?? '' },
                                    )}
                                </span>
                            </p>
                        ) : null}
                        {error ? (
                            <p className="text-[12.5px]/[18px] text-status-down" role="alert">
                                {error}
                            </p>
                        ) : null}
                        <div className="flex justify-end gap-2">
                            <DashButton label={trans('Cancel')} onClick={() => onOpenChange?.(false)} />
                            <DashButton variant={hard ? 'danger' : 'primary'} label={hard ? trans('Power cycle') : trans('Restart')} loading={sending} onClick={confirm} />
                        </div>
                    </>
                )}
            </DialogContent>
        </Dialog>
    );
}
