/** A Railway action that asks first (stop, roll back): what it does, then Cancel and the action. Railway's refusal shows in it. */
import type { ReactNode } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { trans } from '@/ui/lib/i18n';

type Props = {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: string;
    description: string;
    confirmLabel: string;
    danger?: boolean;
    loading?: boolean;
    disabled?: boolean;
    error?: string | null;
    onConfirm: () => void;
    children?: ReactNode;
};

export default function RailwayConfirmDialog({ open, onOpenChange, title, description, confirmLabel, danger = false, loading = false, disabled = false, error = null, onConfirm, children }: Props) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>{description}</DialogDescription>
                </DialogHeader>
                {children}
                {error ? (
                    <p className="text-[12.5px]/[18px] text-status-down" role="alert">
                        {error}
                    </p>
                ) : null}
                <div className="flex justify-end gap-2">
                    <DashButton label={trans('Cancel')} onClick={() => onOpenChange(false)} />
                    <DashButton variant={danger ? 'danger' : 'primary'} label={confirmLabel} loading={loading} disabled={disabled} onClick={onConfirm} />
                </div>
            </DialogContent>
        </Dialog>
    );
}