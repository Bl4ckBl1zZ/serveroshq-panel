/** resources/js/components/integrations/TailnetCommands.vue */
import { useMemo } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { useMounted } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { toast } from '@/ui/lib/toast';

/** v-model:open → open / onOpenChange. */
export default function TailnetCommands({
    open = false,
    onOpenChange,
    title,
    description,
    commands,
    expiresAt = null,
    reason = null,
}: {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    title: string;
    description: string;
    commands: string[];
    expiresAt?: string | null;
    reason?: string | null;
}) {
    const mounted = useMounted();
    // The browser's own clock and locale, like Vue's toLocaleTimeString.
    const expires = useMemo(
        () =>
            expiresAt && mounted
                ? new Date(expiresAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                  })
                : null,
        [expiresAt, mounted],
    );

    async function copy(): Promise<void> {
        try {
            await navigator.clipboard.writeText(commands.join('\n'));
            toast.success(trans('Copied.'));
        } catch {
            toast.error(trans('Couldn’t copy. Select it and copy it yourself.'));
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal gap-0 !rounded-[12px] p-0 font-ui text-fg-primary sm:max-w-[560px]">
                <div className="flex flex-col gap-0.5 px-5 pt-[18px] pb-4">
                    <DialogTitle className="text-[16px]/6 font-medium tracking-[-0.01em]">{title}</DialogTitle>
                    <DialogDescription className="text-[13px]/5 text-fg-tertiary">{description}</DialogDescription>
                </div>
                <div className="flex flex-col gap-3 px-5 pb-[18px]">
                    {reason ? (
                        <p className="flex items-start gap-2 rounded-[8px] border-[0.5px] border-[rgba(240,148,60,0.25)] bg-[rgba(240,148,60,0.07)] px-3 py-2 text-[12.5px]/[18px] text-fg-secondary">
                            <FilledIcon name="info-fill" size={14} className="mt-0.5 shrink-0 text-status-pending" />
                            {reason}
                        </p>
                    ) : null}
                    <pre className="overflow-x-auto rounded-[8px] border-[0.5px] border-edge-field bg-surface-field px-3 py-2.5 font-ui-mono text-[12px]/[19px] break-all whitespace-pre-wrap text-fg-primary select-all">
                        {commands.join('\n')}
                    </pre>
                    {expires ? (
                        <p className="text-[12px]/4 text-fg-muted">
                            {trans('The key works once and runs out at :time. ServerOS doesn’t keep it, and links the machine as soon as it joins.', { time: expires })}
                        </p>
                    ) : null}
                </div>
                <div className="flex justify-end gap-2 border-t-[0.5px] border-edge bg-surface-card-footer py-3 pr-4 pl-5">
                    <DashButton label={trans('Close')} onClick={() => onOpenChange?.(false)} />
                    <DashButton variant="primary" icon="copy" label={trans('Copy commands')} onClick={() => void copy()} />
                </div>
            </DialogContent>
        </Dialog>
    );
}
