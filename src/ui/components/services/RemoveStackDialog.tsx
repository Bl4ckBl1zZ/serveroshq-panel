/** The Remove dialog of a Compose stack, from resources/js/pages/workspace/Services.vue */
import { useState } from 'react';
import type { FormEvent } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import type { WorkspaceService } from '@/ui/components/machines/serviceFilters';
import { postAction, removeBody, removeTargets } from '@/ui/components/services/composeStack';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import TickBox from '@/ui/components/workspace/TickBox';
import { trans } from '@/ui/lib/i18n';
import { toast } from '@/ui/lib/toast';

/** Mounted while it's open, so it starts empty each time. */
export default function RemoveStackDialog({
    workspaceSlug,
    name,
    services,
    onClose,
    onRemoved,
}: {
    workspaceSlug: string;
    name: string;
    /** Every service of the stack. */
    services: WorkspaceService[];
    onClose: () => void;
    onRemoved: () => void;
}) {
    const [confirm, setConfirm] = useState('');
    const [data, setData] = useState(false);
    const [dataSure, setDataSure] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);
    const adopted = services.some((service) => service.origin !== 'created');

    async function remove(event: FormEvent): Promise<void> {
        event.preventDefault();
        if (busy) return;
        if (confirm.trim() !== name) {
            setError(trans('Type the stack’s name to confirm.'));

            return;
        }

        setBusy(true);
        setError(null);
        const results = await Promise.all(removeTargets(services).map((service) => postAction(workspaceSlug, service, removeBody(service, data, dataSure))));
        setBusy(false);

        const failed = results.find((result) => !result.ok);
        if (failed && !results.some((result) => result.ok)) {
            setError(failed.error);

            return;
        }
        if (failed) toast.error(failed.error);
        onClose();
        toast.success(trans('Removing :name.', { name }));
        onRemoved();
    }

    return (
        <Dialog
            open
            onOpenChange={(open) => {
                if (!open) onClose();
            }}
        >
            <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{trans('Remove :name?', { name })}</DialogTitle>
                    <DialogDescription>
                        {adopted
                            ? trans('Each of its :count containers stops and is deleted. Volumes are kept unless you choose otherwise, and folders they use on the machine are never touched.', {
                                  count: String(services.length),
                              })
                            : trans('The whole Compose stack stops and its containers are deleted. Data in volumes is kept unless you choose otherwise.')}
                    </DialogDescription>
                </DialogHeader>
                <form className="flex flex-col gap-4" onSubmit={(event) => void remove(event)}>
                    <div className="grid gap-2">
                        <label htmlFor="remove-stack-confirm" className="text-[13px]/5">
                            {trans('Type')} <span className="font-ui-mono text-fg-primary">{name}</span> {trans('to confirm.')}
                        </label>
                        <Input id="remove-stack-confirm" value={confirm} onChange={(event) => setConfirm(event.target.value)} autoComplete="off" spellCheck={false} className="font-ui-mono" />
                    </div>
                    <label className="flex cursor-pointer items-start gap-2.5 text-[13px]/5 text-fg-secondary select-none">
                        <TickBox
                            value={data}
                            onValueChange={(on) => {
                                setData(on);
                                if (!on) setDataSure(false);
                            }}
                            className="mt-0.5"
                        />
                        <span>{trans('Also delete its data (volumes). This can’t be undone.')}</span>
                    </label>
                    {data && adopted ? (
                        <label className="flex cursor-pointer items-start gap-2.5 text-[13px]/5 text-fg-secondary select-none">
                            <TickBox value={dataSure} onValueChange={setDataSure} className="mt-0.5" />
                            <span>{trans('ServerOS didn’t create these. Delete their Docker volumes anyway.')}</span>
                        </label>
                    ) : null}
                    {error ? <p className="text-[13px]/5 text-status-down">{error}</p> : null}
                    <div className="flex justify-end gap-2">
                        <DashButton label={trans('Cancel')} onClick={onClose} />
                        <DashButton type="submit" variant="danger" label={busy ? trans('Removing…') : trans('Remove')} disabled={busy || confirm.trim() !== name || (data && adopted && !dataSure)} />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
