/** resources/js/components/machines/server/DeleteServerDialog.vue */
import DashButton from '@/ui/components/dash/DashButton';
import DashCheckbox from '@/ui/components/dash/DashCheckbox';
import type { MachineCloudServer } from '@/ui/components/integrations/integrations';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { useForm, usePage } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import serverRoutes from '@/ui/routes/workspace/machines/server';
import type { Workspace } from '@/ui/types';

type Props = {
    machine: { id: number; name: string };
    cloud: MachineCloudServer;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
};

export default function DeleteServerDialog({ machine, cloud, open = false, onOpenChange }: Props) {
    const page = usePage<{ workspace: Workspace }>();
    const form = useForm({ confirm: '', keep: false });

    useWatch(open, (shown) => {
        if (shown) {
            form.reset();
            form.clearErrors();
        }
    });

    const ready = form.data.confirm.trim() === machine.name;

    function submit(): void {
        if (!ready) return;
        form.delete(
            onWorkspace(
                serverRoutes.destroy({
                    workspace: page.props.workspace.slug,
                    machine: machine.id,
                }),
            ).url,
            {
                preserveScroll: true,
                onSuccess: () => onOpenChange?.(false),
            },
        );
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{trans('Delete the server of :name?', { name: machine.name })}</DialogTitle>
                    <DialogDescription>
                        {trans(':provider deletes :server and its disk for good. Everything on it is gone. Its snapshots stay.', {
                            provider: cloud.integration.name,
                            server: cloud.server.name,
                        })}
                    </DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-4"
                    onSubmit={(e) => {
                        e.preventDefault();
                        submit();
                    }}
                >
                    <label className="flex cursor-pointer items-start gap-2.5 text-[13px]/5">
                        <span className="pt-[3px]">
                            <DashCheckbox value={form.data.keep} onValueChange={(v: boolean) => form.setData('keep', v)} label={trans('Keep it in ServerOS')} />
                        </span>
                        <span className="flex flex-col">
                            <span>{trans('Keep it in ServerOS')}</span>
                            <span className="text-[12px]/4 text-muted-foreground">
                                {trans('Its history, deploys and status page stay, shown as offline. Otherwise it’s removed too.')}
                            </span>
                        </span>
                    </label>
                    <div className="grid gap-2">
                        <label htmlFor="delete-server" className="text-[13px]/5">
                            {' ' + trans('Type')} <span className="font-ui-mono text-fg-primary">{machine.name}</span> {trans('to confirm.') + ' '}
                        </label>
                        <div className="dash-field font-ui-mono">
                            <input
                                id="delete-server"
                                value={form.data.confirm}
                                onChange={(e) => form.setData('confirm', e.target.value)}
                                autoComplete="off"
                                spellCheck="false"
                            />
                        </div>
                        {form.errors.confirm ? (
                            <span className="text-[12px]/4 text-status-down" role="alert">
                                {form.errors.confirm}
                            </span>
                        ) : null}
                    </div>
                    <div className="flex justify-end gap-2">
                        <DashButton label={trans('Cancel')} onClick={() => onOpenChange?.(false)} />
                        <DashButton type="submit" variant="danger" label={trans('Delete server')} loading={form.processing} disabled={!ready} />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
