/** resources/js/components/updates/RolloutDetailDialog.vue */
import { CircleDashed, CircleMinus, LoaderCircle } from 'lucide-react';
import type { ComponentType } from 'react';
import { useEffect, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import AppButton from '@/ui/components/workspace/AppButton';
import MorphHeight from '@/ui/components/workspace/MorphHeight';
import { errorMessage } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { SolarCircleCheck as CircleCheck, SolarCircleX as CircleX } from '@/ui/lib/solarIcons';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import rolloutRoutes from '@/ui/routes/workspace/updates/rollouts';
import { rolloutOpen, rolloutStatus, sendJson, targetStatus, toneText } from './updates';
import type { RolloutDetail, RolloutTarget } from './updates';

const icons: Record<RolloutTarget['state'], ComponentType<{ className?: string; strokeWidth?: number; 'aria-hidden'?: boolean | 'true' }>> = {
    pending: CircleDashed,
    running: LoaderCircle,
    done: CircleCheck,
    failed: CircleX,
    skipped: CircleMinus,
};

export default function RolloutDetailDialog({
    rolloutId,
    canManage,
    open,
    onOpenChange,
    onChanged,
}: {
    rolloutId: number | null;
    canManage: boolean;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onChanged?: () => void;
}) {
    const page = usePage<{ workspace: { slug: string } }>();
    const slug = page.props.workspace.slug;

    const [rollout, setRollout] = useState<RolloutDetail | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [cancelling, setCancelling] = useState(false);

    // The latest values for the polling loop, which outlives a render.
    const live = useRef({ open, rolloutId, rollout, onChanged });
    useEffect(() => {
        live.current = { open, rolloutId, rollout, onChanged };
    });
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    async function load(): Promise<void> {
        clearTimeout(timer.current);
        const { open: isOpen, rolloutId: id } = live.current;
        if (!isOpen || id === null) return;
        let current = live.current.rollout;
        try {
            const { rollout: fresh } = await sendJson<{ rollout: RolloutDetail }>('GET', onWorkspace(rolloutRoutes.show({ workspace: slug, rollout: id })).url);
            if (!live.current.open || live.current.rolloutId !== id) return;
            const wasOpen = current ? rolloutOpen(current) : false;
            current = fresh;
            live.current.rollout = fresh;
            setRollout(fresh);
            setError(null);
            if (wasOpen && !rolloutOpen(fresh)) live.current.onChanged?.();
        } catch (cause) {
            if (!live.current.open || live.current.rolloutId !== id) return;
            setError(errorMessage(cause));
        }
        if (live.current.open && current && rolloutOpen(current)) {
            timer.current = setTimeout(() => void load(), 3000);
        }
    }

    useEffect(() => {
        if (!open) {
            clearTimeout(timer.current);
            return;
        }
        live.current = { ...live.current, open, rolloutId, rollout: null };
        const start = setTimeout(() => {
            setRollout(null);
            void load();
        });

        return () => {
            clearTimeout(start);
            clearTimeout(timer.current);
        };
        // load reads everything it needs through `live`.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, rolloutId]);

    async function cancel(): Promise<void> {
        if (!rollout || cancelling) return;
        setCancelling(true);
        try {
            const { rollout: fresh } = await sendJson<{ rollout: RolloutDetail }>('DELETE', onWorkspace(rolloutRoutes.cancel({ workspace: slug, rollout: rollout.id })).url);
            live.current.rollout = fresh;
            setRollout(fresh);
            toast.success(trans('Rollout cancelled. Installs already running finish.'));
            onChanged?.();
            void load();
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setCancelling(false);
        }
    }

    const plan = rollout
        ? [
              rollout.everything ? trans('Every waiting update') : rollout.mode === 'exact' ? trans('Exact versions') : trans('Latest versions'),
              rollout.batchSize
                  ? rollout.stopOnFailure
                      ? trans(':count at a time, stops if one fails', { count: String(rollout.batchSize) })
                      : trans(':count at a time', { count: String(rollout.batchSize) })
                  : trans('All at once'),
              rollout.reboot === 'if_required' ? trans('Restarts if needed') : trans('No restarts'),
              rollout.scheduledFor && rollout.state === 'pending' ? trans('Starts :when', { when: new Date(rollout.scheduledFor).toLocaleString() }) : null,
          ]
              .filter(Boolean)
              .join(' · ')
        : '';

    const packages = (rollout?.packages ?? []).map((p) => (p.version ? `${p.name} ${p.version}` : p.name)).join(', ');

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle className="truncate">{rollout?.name ?? trans('Rollout')}</DialogTitle>
                    <DialogDescription>{plan || ' '}</DialogDescription>
                </DialogHeader>

                <MorphHeight>
                    {!rollout && !error ? (
                        <p className="flex items-center gap-2 py-4 text-[13px]/5 text-(--ds-text-muted)" role="status">
                            <LoaderCircle className="size-3.5 animate-spin motion-reduce:animate-none" strokeWidth={2} />
                            {trans('Loading…')}
                        </p>
                    ) : error ? (
                        <p className="py-4 text-[13px]/5 text-(--ds-red)">{error}</p>
                    ) : rollout ? (
                        <div className="flex flex-col gap-4">
                            <p className="flex flex-wrap items-center gap-x-2 text-[13px]/5">
                                <span className={cn('font-medium', toneText[rolloutStatus(rollout).tone])}>{rolloutStatus(rollout).label}</span>
                                <span className="text-(--ds-text-muted) tabular-nums">
                                    {trans(':finished of :total done', { finished: String(rollout.finished), total: String(rollout.total) })}
                                </span>
                                {rollout.failed ? <span className="text-(--ds-red) tabular-nums">· {trans(':count failed', { count: String(rollout.failed) })}</span> : null}
                                {rollout.skipped ? (
                                    <span className="text-(--ds-text-muted) tabular-nums">· {trans(':count skipped', { count: String(rollout.skipped) })}</span>
                                ) : null}
                            </p>
                            {packages ? (
                                <p className="truncate font-ui-mono text-xs/5 text-(--ds-text-muted)" title={packages}>
                                    {packages}
                                </p>
                            ) : null}

                            <ul className="ds-tile ds-tile-rows flex max-h-[50svh] flex-col overflow-y-auto">
                                {rollout.machines.map((machine) => {
                                    const Icon = icons[machine.state];
                                    const status = targetStatus(machine);

                                    return (
                                        <li key={machine.machineId} className="ds-tile-row">
                                            <div className="flex min-h-11 items-start gap-3 px-4 py-2.5 text-[13.5px]/5">
                                                <Icon
                                                    className={cn('mt-0.5 size-4 shrink-0', toneText[status.tone], status.busy && 'animate-spin motion-reduce:animate-none')}
                                                    strokeWidth={2}
                                                    aria-hidden="true"
                                                />
                                                <div className="flex min-w-0 flex-col gap-0.5">
                                                    <span className="truncate font-medium">{machine.name}</span>
                                                    {machine.outcome ? <span className="text-[13px]/5 text-(--ds-text-muted)">{machine.outcome}</span> : null}
                                                    {machine.state === 'pending' ? (
                                                        <>
                                                            {machine.mayRestart?.length ? (
                                                                <span className="text-[13px]/5 text-(--ds-text-muted)">
                                                                    {trans('May restart :units', { units: machine.mayRestart.join(', ') })}
                                                                </span>
                                                            ) : null}
                                                            {(machine.heldBack ?? []).map((held) => (
                                                                <span key={held.name} className="text-[13px]/5 text-(--ds-amber)">
                                                                    {trans('Held back: :name, because it may restart :units', { name: held.name, units: held.units.join(' and ') })}
                                                                </span>
                                                            ))}
                                                        </>
                                                    ) : null}
                                                </div>
                                                <span className="ml-auto flex shrink-0 items-center gap-3 text-[13px] tabular-nums">
                                                    <span className={toneText[status.tone]}>{status.label}</span>
                                                    <span className="hidden w-24 text-right text-(--ds-text-muted) sm:inline">
                                                        {machine.finishedAt || machine.startedAt ? timeAgo(machine.finishedAt ?? machine.startedAt) : ''}
                                                    </span>
                                                </span>
                                            </div>
                                        </li>
                                    );
                                })}
                            </ul>

                            <div className="flex items-center justify-between gap-2">
                                <span className="text-[13px]/5 text-(--ds-text-muted)">
                                    {rollout.by ? trans('Started by :name, :when', { name: rollout.by, when: timeAgo(rollout.createdAt) }) : timeAgo(rollout.createdAt)}
                                </span>
                                <div className="flex items-center gap-2">
                                    {canManage && rolloutOpen(rollout) ? (
                                        <AppButton size="sm" disabled={cancelling} onClick={() => void cancel()}>
                                            {trans('Cancel rollout')}
                                        </AppButton>
                                    ) : null}
                                    <AppButton size="sm" onClick={() => onOpenChange(false)}>
                                        {trans('Close')}
                                    </AppButton>
                                </div>
                            </div>
                        </div>
                    ) : null}
                </MorphHeight>
            </DialogContent>
        </Dialog>
    );
}
