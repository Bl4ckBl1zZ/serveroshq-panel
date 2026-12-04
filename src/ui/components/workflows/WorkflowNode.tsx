/** resources/js/components/workflows/WorkflowNode.vue */
import { TriangleAlert, X } from 'lucide-react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';
import { STEPS } from './kinds';
import type { WorkflowNode as WorkflowNodeData } from './kinds';
import type { NodeVisual } from './visual';

export default function WorkflowNode({
    node,
    selected,
    targeted,
    dragging,
    runState,
    problem,
    editing,
    readOnly,
    visual,
    subtitle,
    onNodePointerdown,
    onOpen,
}: {
    node: WorkflowNodeData;
    selected: boolean;
    targeted: boolean;
    dragging: boolean;
    runState: string;
    problem: string | null;
    editing: boolean;
    readOnly: boolean;
    visual: NodeVisual;
    subtitle: string;
    onNodePointerdown: (id: string, event: ReactPointerEvent) => void;
    onOpen: (id: string) => void;
}) {
    const active = ['running', 'waiting'].includes(runState);
    const dimmed = ['skipped', 'pending', 'cancelled'].includes(runState);

    const stateLabel =
        (
            {
                succeeded: trans('Ran'),
                failed: trans('Failed'),
                running: trans('Running'),
                waiting: trans('Waiting'),
                cancelled: trans('Cancelled'),
                pending: trans('Queued'),
                skipped: trans('Didn’t run'),
            } as Record<string, string>
        )[runState] ?? null;

    return (
        <div
            data-node={node.id}
            data-selected={selected || undefined}
            data-dragging={dragging || undefined}
            data-run={runState === 'idle' ? undefined : runState}
            className={cn('group/node absolute top-0 left-0 h-[86px] w-[214px] font-ui data-dragging:z-10', node.fresh && 'wf-node-fresh')}
            style={{ translate: `${node.x}px ${node.y}px` }}
        >
            <div
                className={cn(
                    'flex size-full flex-col rounded-[19px] border-[0.5px] bg-[#f3f3f3] p-[5px] drop-shadow-[0_6px_8px_rgb(0_0_0/0.08)] transition-[border-color,box-shadow] duration-150 dark:bg-[#101010] dark:drop-shadow-[0_8px_9px_rgb(0_0_0/0.55)]',
                    selected || targeted ? 'border-dash-blue shadow-[0_0_0_1px_var(--dash-blue)]' : 'border-[#e0e0e0] dark:border-[#262626]',
                    readOnly ? 'cursor-pointer' : 'cursor-grab group-data-dragging/node:cursor-grabbing',
                )}
                title={problem ?? undefined}
                onPointerDown={(e) => onNodePointerdown(node.id, e)}
                onDoubleClick={() => onOpen(node.id)}
            >
                <div className="relative flex min-h-0 flex-1 items-center gap-3 overflow-clip rounded-[14px] border-[0.5px] border-[#e4e4e4] bg-[linear-gradient(164.5deg,#ffffff_14.286%,#f7f7f7_85.714%)] px-4 dark:border-[#2e2e2e] dark:bg-[linear-gradient(164.5deg,#222222_14.286%,#161616_85.714%)] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.05)]">
                    {active ? <span aria-hidden="true" className="pointer-events-none absolute inset-0 animate-pulse rounded-[inherit] bg-status-deploying/8 motion-reduce:hidden" /> : null}
                    <span className={cn('flex size-[22px] shrink-0 items-center justify-center', dimmed && 'opacity-60')}>
                        {visual.logo ? <BrandLogo name={visual.logo} src={visual.logoSrc} size={22} /> : <FilledIcon name={visual.icon} size={22} className="text-fg-primary" />}
                    </span>
                    <span className={cn('flex min-w-0 flex-1 flex-col whitespace-nowrap', dimmed && 'opacity-70')}>
                        <span className="truncate text-[13.5px]/[18px] font-medium tracking-[-0.01em] text-fg-primary">{node.title || STEPS[node.kind].title}</span>
                        <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">{subtitle}</span>
                    </span>
                    <span className="absolute top-[9.5px] right-[8.5px] flex size-3 items-center justify-center" title={problem && !readOnly ? problem : (stateLabel ?? undefined)}>
                        {problem && !readOnly ? (
                            <TriangleAlert className="size-3 text-status-pending" strokeWidth={2.2} aria-label={problem} />
                        ) : runState === 'succeeded' ? (
                            <svg className="size-3" viewBox="0 0 12 12" fill="none" aria-label={trans('Ran')}>
                                <path d="M10 3L4.5 8.5L2 6" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" stroke="#3EC46D" />
                            </svg>
                        ) : runState === 'failed' ? (
                            <X className="size-3 text-status-down" strokeWidth={2.4} aria-label={trans('Failed')} />
                        ) : active ? (
                            <span className="size-1.5 animate-pulse rounded-full bg-status-deploying" aria-label={stateLabel ?? undefined} />
                        ) : null}
                    </span>
                </div>
            </div>

            {selected && !dragging && !editing ? (
                <div className="absolute -top-9 right-0" onPointerDown={(e) => e.stopPropagation()}>
                    <button type="button" className="dash-button dash-button--secondary dash-button--sm" onClick={() => onOpen(node.id)}>
                        {readOnly ? trans('Details') : trans('Edit')}
                    </button>
                </div>
            ) : null}
        </div>
    );
}
