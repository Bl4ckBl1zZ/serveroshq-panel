/** resources/js/components/machines/access/AddKeyDialog.vue */
import type { FormEvent } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { useForm } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import accessRoutes from '@/ui/routes/workspace/machines/access';

type Props = {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    workspaceSlug: string;
    machineId: number;
    machineName: string;
    login: string;
    mode: 'ask' | 'key' | 'own';
    onDone?: () => void;
};

export default function AddKeyDialog({ open = false, onOpenChange, workspaceSlug, machineId, machineName, login, mode, onDone }: Props) {
    const form = useForm({ key: '', note: '', login });

    useWatch(open, (value) => {
        if (value) {
            form.reset();
            form.clearErrors();
        }
    });

    const asking = mode === 'ask';

    function submit(e: FormEvent): void {
        e.preventDefault();
        form.post(
            onWorkspace(
                accessRoutes.request({
                    workspace: workspaceSlug,
                    machine: machineId,
                }),
            ).url,
            {
                preserveScroll: true,
                only: ['access'],
                onSuccess: () => {
                    onOpenChange?.(false);
                    onDone?.();
                },
            },
        );
    }

    return (
        <Dialog open={open} onOpenChange={(value) => onOpenChange?.(value)}>
            <DialogContent className="workspace-panel ds-modal gap-0 !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[540px]" showCloseButton={false}>
                <form className="flex flex-col" onSubmit={submit}>
                    <div className="flex items-start gap-3 pt-[18px] pr-4 pb-4 pl-5">
                        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em] text-fg-primary">
                                {asking
                                    ? trans('Ask for access to :name', {
                                          name: machineName,
                                      })
                                    : trans('Add your key to :name', {
                                          name: machineName,
                                      })}
                            </DialogTitle>
                            <DialogDescription className="text-[13px]/5 text-fg-tertiary">
                                {asking
                                    ? trans('An owner or admin approves it, then ServerOS adds your key.')
                                    : trans('ServerOS puts it on :name straight away.', { name: machineName })}
                            </DialogDescription>
                        </div>
                        <kbd className="flex h-5 items-center rounded-[5px] border-[0.5px] border-edge-strong px-1.5 font-ui text-[11px]/[14px] text-fg-muted">Esc</kbd>
                    </div>

                    <div className="flex flex-col gap-3.5 px-5 pb-[18px]">
                        <label className="flex flex-col gap-1.5">
                            <span className="text-[13px]/5 text-fg-primary">{trans('Your public key')}</span>
                            <textarea
                                value={form.data.key}
                                onChange={(e) => form.setData('key', e.target.value)}
                                autoFocus
                                rows={3}
                                spellCheck={false}
                                autoComplete="off"
                                placeholder={trans('ssh-ed25519 AAAA… you@laptop')}
                                className="min-h-[76px] resize-none rounded-[8px] border-[0.5px] border-edge-field bg-surface-field px-2.5 py-2 font-ui-mono text-[12px]/[18px] break-all text-fg-primary shadow-field outline-none placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)] focus:shadow-[0_0_0_3px_rgba(51,97,255,0.25)]"
                            />
                            {form.errors.key ? (
                                <span className="text-[12px]/4 text-status-down">{form.errors.key}</span>
                            ) : (
                                <span className="text-[12px]/4 text-fg-muted">{trans('The line in ~/.ssh/id_ed25519.pub on your computer. Never the private key.')}</span>
                            )}
                        </label>

                        <div className="flex flex-col rounded-[10px] border-[0.5px] border-edge-card bg-surface-card">
                            <div className="flex items-center gap-3 py-[9px] pr-2.5 pl-3.5">
                                <div className="flex min-w-0 flex-1 flex-col">
                                    <span className="text-[13px]/5 text-fg-primary">{trans('Logs in as')}</span>
                                    <span className="text-[12px]/4 text-fg-muted">
                                        {trans('The login ServerOS looks after on :name', {
                                            name: machineName,
                                        })}
                                    </span>
                                </div>
                                <span className="flex h-[30px] w-[190px] items-center rounded-[7px] border-[0.5px] border-edge-card bg-surface-field pr-[9px] pl-2.5 font-ui-mono text-[12px]/4 text-fg-primary shadow-field">
                                    {login}
                                </span>
                            </div>
                            {asking ? (
                                <label className="flex items-center gap-3 border-t-[0.5px] border-edge py-[9px] pr-2.5 pl-3.5">
                                    <span className="flex min-w-0 flex-1 flex-col">
                                        <span className="text-[13px]/5 text-fg-primary">{trans('Why')}</span>
                                        <span className="text-[12px]/4 text-fg-muted">{trans('Optional, for whoever approves it')}</span>
                                    </span>
                                    <input
                                        value={form.data.note}
                                        onChange={(e) => form.setData('note', e.target.value)}
                                        maxLength={300}
                                        placeholder={trans('Debugging the queue')}
                                        className="h-[30px] w-[190px] rounded-[7px] border-[0.5px] border-edge-card bg-surface-field px-2.5 text-[13px]/5 text-fg-primary shadow-field outline-none placeholder:text-fg-faint focus:border-[rgba(51,97,255,0.7)]"
                                    />
                                </label>
                            ) : null}
                        </div>

                        {form.errors.note || form.errors.login ? <p className="text-[12px]/4 text-status-down">{form.errors.note ?? form.errors.login}</p> : null}
                        {asking ? (
                            <p className="flex items-start gap-2.5 rounded-[8px] border-[0.5px] border-edge-card px-3 py-2.5 text-[12px]/[18px] text-fg-secondary">
                                <FilledIcon name="info-fill" size={14} className="mt-0.5 text-fg-muted" />
                                {trans('Owners and admins get an email. Nothing changes on :name until one of them approves.', { name: machineName })}
                            </p>
                        ) : null}
                    </div>

                    <div className="flex items-center gap-2 border-t-[0.5px] border-edge bg-surface-card-footer py-3 pr-4 pl-5">
                        <span className="grow" />
                        <DashButton label={trans('Cancel')} onClick={() => onOpenChange?.(false)} />
                        <DashButton
                            type="submit"
                            variant="primary"
                            label={asking ? trans('Ask for access') : trans('Add key')}
                            loading={form.processing}
                            disabled={!form.data.key.trim()}
                        />
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
