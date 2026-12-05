/**
 * Deletes a service imported from Railway at Railway, in its environment, after its name is
 * typed (DELETE workspace.external-services.railway.destroy). It goes from Services too, and
 * the page moves to the Services list.
 *
 *   <RailwayDeleteDialog open={deleting} onOpenChange={setDeleting} workspaceSlug={workspace.slug}
 *       serviceId={service.id} name={service.name} environment={railway.environment.name} project={railway.project.name} />
 */
import DashButton from '@/ui/components/dash/DashButton';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { useForm } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import { destroy } from '@/ui/routes/workspace/external-services/railway';

export type RailwayDeleteDialogProps = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    workspaceSlug: string;
    /** The external service's id. */
    serviceId: number;
    /** The external service's name, which has to be typed. */
    name: string;
    /** The Railway environment and project it's deleted from. */
    environment: string;
    project: string;
};

export default function RailwayDeleteDialog({ open, onOpenChange, workspaceSlug, serviceId, name, environment, project }: RailwayDeleteDialogProps) {
    const form = useForm({ confirm: '' });

    useWatch(open, (shown) => {
        if (shown) {
            form.reset();
            form.clearErrors();
        }
    });

    const ready = form.data.confirm.trim() === name;
    const errors = form.errors as Record<string, string | undefined>;

    function submit(): void {
        if (!ready) return;
        form.delete(onWorkspace(destroy({ workspace: workspaceSlug, externalService: serviceId })).url, {
            preserveScroll: true,
            onSuccess: () => onOpenChange(false),
        });
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{trans('Delete :name at Railway', { name })}</DialogTitle>
                    <DialogDescription>
                        {trans('Railway deletes it from :environment in :project, with its deployments and domains. A volume attached to it follows Railway’s rules. Other environments keep their copy. It’s removed from Services too.', {
                            environment,
                            project,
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
                    <div className="grid gap-2">
                        <label htmlFor="delete-railway-service" className="text-[13px]/5">
                            {' ' + trans('Type')} <span className="font-ui-mono text-fg-primary">{name}</span> {trans('to confirm.') + ' '}
                        </label>
                        <div className="dash-field font-ui-mono">
                            <input id="delete-railway-service" value={form.data.confirm} onChange={(e) => form.setData('confirm', e.target.value)} autoComplete="off" spellCheck="false" />
                        </div>
                        {errors.confirm ? (
                            <span className="text-[12px]/4 text-status-down" role="alert">
                                {errors.confirm}
                            </span>
                        ) : null}
                    </div>
                    {errors.railway ? (
                        <p
                            className="rounded-[8px] border-[0.5px] border-[rgba(240,105,90,0.25)] bg-[rgba(240,105,90,0.07)] px-3 py-2 text-[12.5px]/[18px] text-fg-secondary"
                            role="alert"
                        >
                            {errors.railway}
                        </p>
                    ) : null}
                    <div className="flex justify-end gap-2">
                        <DashButton label={trans('Cancel')} onClick={() => onOpenChange(false)} />
                        <DashButton type="submit" variant="danger" label={trans('Delete at Railway')} loading={form.processing} disabled={!ready} />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
