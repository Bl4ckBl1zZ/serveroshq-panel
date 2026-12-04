/** resources/js/components/workflows/SimpleChain.vue */
import { ChevronDown, CornerDownRight } from 'lucide-react';
import { Fragment } from 'react';
import { trans } from '@/ui/lib/i18n';
import { SolarTrash2 as Trash2, SolarTriangleAlert as TriangleAlert } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import { STEPS, stepTheme } from './kinds';
import type { PortId } from './kinds';
import SimpleAddMenu from './SimpleAddMenu';
import { useSimple } from './simple';
import type { SimpleStep } from './simple';
import StepSettings from './StepSettings';
import { useEditorState, useWorkflowEditor } from './useWorkflowEditor';

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

export default function SimpleChain({ steps, depth }: { steps: SimpleStep[]; depth: number }) {
    const editor = useWorkflowEditor();
    const readOnly = useEditorState((s) => s.readOnly);
    const run = useEditorState((s) => s.run);
    const ctx = useSimple();

    const runLook: Record<string, { label: string; className: string }> = {
        succeeded: { label: trans('Done'), className: 'text-(--ds-green) bg-(--ds-green)/12' },
        failed: { label: trans('Failed'), className: 'text-(--ds-red) bg-(--ds-red)/12' },
        running: { label: trans('Running'), className: 'text-(--ds-blue) bg-(--ds-blue)/12' },
        waiting: { label: trans('Waiting'), className: 'text-(--ds-blue) bg-(--ds-blue)/12' },
        pending: { label: trans('Next'), className: 'text-(--ds-text-muted) bg-(--ds-hover)' },
        cancelled: { label: trans('Cancelled'), className: 'text-(--ds-text-muted) bg-(--ds-hover)' },
    };

    function addAt(side: SimpleStep['sides'][number]): { from: string; port: PortId } {
        const last = side.chain.at(-1)?.node;

        return last ? { from: last.id, port: ctx.mainPort(last) } : { from: side.from, port: side.port };
    }

    const top = depth === 0;
    const problems = ctx.problems();

    return (
        <div className={cn('simple-chain flex flex-col', top ? '' : 'gap-2')}>
            {steps.map((step, i) => {
                const Icon = STEPS[step.node.kind].icon;
                const ran = ctx.runStep(step.node.id);
                const look = ran ? runLook[ran.state] : undefined;

                return (
                    <Fragment key={step.node.id}>
                        {top && i > 0 ? (
                            <>
                                <div className="ml-[27px] h-5 w-px bg-(--ds-border-strong)" aria-hidden="true" />
                                {i === 1 ? <p className="mb-2 ml-[52px] text-[11px]/4 font-semibold tracking-wide text-(--ds-text-faint) uppercase">{' ' + trans('Then') + ' '}</p> : null}
                            </>
                        ) : null}

                        <div className={cn('ds-tile overflow-hidden transition-opacity', run && !ran && 'opacity-45')} style={stepTheme(step.node.kind)}>
                            <button
                                type="button"
                                className={cn('flex w-full cursor-pointer items-start gap-3 text-left hover:bg-(--ds-row-hover)', focusRing, top ? 'px-3.5 py-3' : 'px-3.5 py-2.5')}
                                aria-expanded={ctx.open === step.node.id}
                                onClick={() => ctx.toggle(step.node.id)}
                            >
                                <span className={cn('simple-icon mt-0.5 flex shrink-0 items-center justify-center', top ? 'size-8 rounded-[8px]' : 'size-7 rounded-[7px]')} aria-hidden="true">
                                    <Icon className={top ? 'size-4' : 'size-3.5'} strokeWidth={2} />
                                </span>
                                <span className="flex min-w-0 grow flex-col gap-0.5">
                                    {top ? (
                                        <span className="text-[11px]/4 font-semibold tracking-wide text-(--ds-text-faint) uppercase">
                                            {step.node.kind === 'trigger' ? trans('When') : STEPS[step.node.kind].label}
                                        </span>
                                    ) : null}
                                    <span className={cn('font-medium', top ? 'text-[14px]/5' : 'text-[13.5px]/5')}>{step.node.title || STEPS[step.node.kind].title}</span>
                                    <span className={cn('truncate text-(--ds-text-muted)', top ? 'text-[13px]/5' : 'text-[12.5px]/5')}>{ctx.detail(step.node)}</span>
                                    {problems[step.node.id] && !run ? (
                                        <span className="mt-1 flex items-center gap-1.5 text-[12.5px]/5 text-(--ds-amber)">
                                            <TriangleAlert className="size-3.5 shrink-0" />
                                            {problems[step.node.id]}
                                        </span>
                                    ) : null}
                                    {ran?.message ? <span className="mt-1 text-[12.5px]/5 text-(--ds-text-secondary)">{ran.message}</span> : null}
                                </span>
                                {ran ? <span className={cn('mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[11px]/4 font-semibold', look?.className)}>{look?.label}</span> : null}
                                <ChevronDown className={cn('mt-1.5 size-4 shrink-0 text-(--ds-text-faint) transition-transform', ctx.open === step.node.id ? '' : '-rotate-90')} />
                            </button>

                            {ctx.open === step.node.id ? (
                                <div className="flex flex-col gap-4 border-t border-(--ds-divider) px-4 py-4">
                                    <label className="flex flex-col gap-1.5">
                                        <span className="text-[12px]/5 font-[550] text-(--wf-muted)">{trans('Name')}</span>
                                        <input
                                            className="wf-field h-9 w-full px-3 text-[13px]/5"
                                            value={step.node.title}
                                            disabled={readOnly}
                                            maxLength={80}
                                            onChange={(e) => editor.updateNode(step.node.id, { title: e.target.value })}
                                        />
                                    </label>
                                    <StepSettings node={step.node} options={ctx.options()} webhookUrl={ctx.webhookUrl()} twoFactor={ctx.twoFactor()} onRotateWebhook={() => ctx.rotateWebhook()} />
                                    {step.node.kind !== 'trigger' && !readOnly ? (
                                        <button
                                            type="button"
                                            className={cn('flex w-fit cursor-pointer items-center gap-1.5 rounded text-[12.5px]/5 text-(--ds-text-muted) hover:text-(--ds-red)', focusRing)}
                                            onClick={() => ctx.remove(step.node)}
                                        >
                                            <Trash2 className="size-3.5" />
                                            {trans('Remove this step') + ' '}
                                        </button>
                                    ) : null}
                                </div>
                            ) : null}
                        </div>

                        {step.sides.map((side) => (
                            <div key={side.port + (side.chain[0]?.node.id ?? '')} className={cn('ml-[27px] border-l border-dashed border-(--ds-border-strong) pl-5', top ? 'mt-2' : '')}>
                                <p className="flex items-center gap-1.5 pt-1 pb-2 text-[12.5px]/5 font-medium text-(--ds-text-secondary)">
                                    <CornerDownRight className="size-3.5 text-(--ds-text-faint)" />
                                    {side.label}
                                </p>
                                {side.chain.length ? <SimpleChain steps={side.chain} depth={depth + 1} /> : null}
                                {side.jump ? (
                                    <p className="mt-2 text-[12.5px]/5 text-(--ds-text-muted)">{' ' + trans('Then carries on at “:value”.', { value: side.jump.title || STEPS[side.jump.kind].title }) + ' '}</p>
                                ) : !readOnly && !side.parallel ? (
                                    // Vue passed class="mt-1", but SimpleAddMenu's root renders no element there, so the margin never applied.
                                    <SimpleAddMenu
                                        label={
                                            side.chain.length
                                                ? trans('Add a step')
                                                : side.port === 'failed'
                                                  ? trans('Choose what happens if it fails')
                                                  : side.port === 'true'
                                                    ? trans('Choose what happens if yes')
                                                    : trans('Choose what happens if not')
                                        }
                                        onPick={(kind) => ctx.add(kind, addAt(side).from, addAt(side).port)}
                                    />
                                ) : null}
                            </div>
                        ))}

                        {step.jump ? (
                            <p className={cn('mt-2 text-[12.5px]/5 text-(--ds-text-muted)', top ? 'ml-[52px]' : '')}>
                                {' ' + trans('Then carries on at “:value”.', { value: step.jump.title || STEPS[step.jump.kind].title }) + ' '}
                            </p>
                        ) : null}
                    </Fragment>
                );
            })}
        </div>
    );
}
