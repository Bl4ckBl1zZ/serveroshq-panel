/** resources/js/components/PasskeyItem.vue */
import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from '@/ui/components/ui/dialog';
import AppButton from '@/ui/components/workspace/AppButton';
import DangerButton from '@/ui/components/workspace/DangerButton';
import { trans } from '@/ui/lib/i18n';
import { SolarKeyRound as KeyRound } from '@/ui/lib/solarIcons';
import type { Passkey } from '@/ui/types';

type Props = {
    passkey: Passkey;
    /** `onFinish` runs when the request ends, whether it worked or not. */
    onRemove?: (id: number, onFinish: () => void) => void;
};

export default function PasskeyItem({ passkey, onRemove }: Props) {
    const [isDeleting, setIsDeleting] = useState(false);

    const handleDelete = () => {
        if (isDeleting) return;
        setIsDeleting(true);
        onRemove?.(passkey.id, () => {
            setIsDeleting(false);
        });
    };

    return (
        <div className="flex items-center justify-between gap-4 px-4.5 py-3">
            <div className="flex min-w-0 items-center gap-3">
                <span className="ds-icon-chip" aria-hidden="true">
                    <KeyRound className="size-4" strokeWidth={2} />
                </span>
                <div className="flex min-w-0 flex-col gap-0.5">
                    <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium">{passkey.name}</span>
                        {passkey.authenticator ? (
                            <span className="rounded-md bg-(--ds-hover) px-1.5 py-0.5 text-[11px]/4 text-(--ds-text-secondary)">{passkey.authenticator}</span>
                        ) : null}
                    </div>
                    <span className="text-xs text-(--ds-text-muted)">
                        {trans('Added :created_at_diff', {
                            created_at_diff: passkey.created_at_diff,
                        })}
                        {passkey.last_used_at_diff
                            ? ' ' +
                              trans('· last used :last_used_at_diff', {
                                  last_used_at_diff: passkey.last_used_at_diff,
                              })
                            : null}
                    </span>
                </div>
            </div>

            <Dialog>
                <DialogTrigger asChild>
                    <AppButton variant="danger" size="sm">
                        <Trash2 className="size-3.5" strokeWidth={1.75} />
                        <span className="sr-only">{trans('Remove :name', { name: passkey.name })}</span>
                    </AppButton>
                </DialogTrigger>

                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogTitle>{trans('Remove :name?', { name: passkey.name })}</DialogTitle>
                    <DialogDescription>{trans('You won’t be able to sign in with it any more.')}</DialogDescription>
                    <div className="flex justify-end gap-2">
                        <DialogClose asChild>
                            <AppButton size="sm">{trans('Cancel')}</AppButton>
                        </DialogClose>
                        <DangerButton label={trans('Remove passkey')} busyLabel={trans('Removing…')} processing={isDeleting} onClick={handleDelete} />
                    </div>
                </DialogContent>
            </Dialog>
        </div>
    );
}
