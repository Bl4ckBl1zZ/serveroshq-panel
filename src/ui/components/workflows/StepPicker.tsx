/** resources/js/components/workflows/StepPicker.vue */
import { useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, Ref } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';
import { STEPS } from './kinds';
import type { StepKind } from './kinds';

type Group = {
    key: string;
    label: string;
    description: string;
    icon: FilledIconName;
    kinds: StepKind[];
};

export default function StepPicker({
    targetLabel,
    draggingKind,
    onItemPointerdown,
    onAdd,
    ref,
}: {
    targetLabel: string | null;
    draggingKind: StepKind | null;
    onItemPointerdown: (kind: StepKind, event: ReactPointerEvent) => void;
    onAdd: (kind: StepKind) => void;
    /** The panel itself (the canvas measures it). */
    ref?: Ref<HTMLElement>;
}) {
    const groups: Group[] = [
        { key: 'services', label: trans('Services'), description: trans('Restart, stop, or run a command.'), icon: 'layers-fill', kinds: ['restart', 'start', 'stop', 'command'] },
        { key: 'deploys', label: trans('Deploys'), description: trans('Redeploy, release or promote.'), icon: 'update-fill', kinds: ['redeploy', 'release', 'promote'] },
        { key: 'checks', label: trans('Checks'), description: trans('Is a site up? Check something.'), icon: 'monitors-fill', kinds: ['check_monitor', 'branch'] },
        { key: 'alerts', label: trans('Alerts'), description: trans('Tell the team, or call a URL.'), icon: 'user-fill', kinds: ['alert', 'http'] },
        { key: 'automations', label: trans('Automations'), description: trans('Start an n8n workflow.'), icon: 'update-fill', kinds: ['n8n'] },
        { key: 'agents', label: trans('Agents'), description: trans('A coding agent looks into it.'), icon: 'terminal-fill', kinds: ['agent'] },
        { key: 'data', label: trans('Data'), description: trans('Back up, or copy data to Staging.'), icon: 'machines-fill', kinds: ['backup', 'copy_data'] },
        { key: 'wait', label: trans('Wait'), description: trans('Pause before the next step.'), icon: 'activity-fill', kinds: ['wait'] },
    ];

    const [query, setQuery] = useState('');
    const [opened, setOpened] = useState<string | null>(null);

    const needle = query.trim().toLowerCase();
    const found = needle
        ? groups
              .flatMap((g) => g.kinds.map((kind) => ({ kind, group: g })))
              .filter(({ kind, group }) => [STEPS[kind].label, STEPS[kind].title, STEPS[kind].description, group.label].join(' ').toLowerCase().includes(needle))
        : null;

    const openGroup = groups.find((g) => g.key === opened) ?? null;

    function onKey(kind: StepKind, event: ReactKeyboardEvent): void {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        onAdd(kind);
    }

    function toggle(key: string): void {
        setOpened(opened === key ? null : key);
    }

    return (
        <aside
            ref={ref}
            aria-label={trans('What happens next?')}
            data-canvas-overlay
            className="absolute top-5 right-5 z-20 flex max-h-[calc(100%-40px)] w-[300px] flex-col overflow-hidden rounded-[14px] border-[0.5px] border-edge-field bg-[#fafafa] shadow-[0_10px_24px_-6px_rgb(0_0_0/0.45),0_1px_2px_rgb(0_0_0/0.5)] dark:bg-[#171717]"
            onPointerDown={(e) => e.stopPropagation()}
        >
            <div className="flex shrink-0 flex-col gap-2.5 px-4 pt-3.5 pb-3">
                <h2 className="flex min-w-0 items-baseline gap-1.5 whitespace-nowrap">
                    <span className="text-[14px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('What happens next?')}</span>
                    {targetLabel ? <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-faint">{trans('after :step', { step: targetLabel })}</span> : null}
                </h2>
                <label className="flex h-[34px] items-center gap-2 rounded-[8px] border-[0.5px] border-[#e0e0e0] bg-white px-2.5 focus-within:border-edge-checkbox-hover dark:border-[#2c2c2c] dark:bg-[#1e1e1e]">
                    <FilledIcon name="search-fill" className="text-fg-muted" />
                    <span className="sr-only">{trans('Search steps')}</span>
                    <input
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        type="search"
                        placeholder={trans('Search steps…')}
                        className="h-full min-w-0 grow bg-transparent text-[13px]/5 tracking-[-0.005em] text-fg-primary outline-none placeholder:text-fg-faint [&::-webkit-search-cancel-button]:hidden"
                        onKeyDown={(e) => {
                            if (e.key !== 'Escape') return;
                            e.stopPropagation();
                            setQuery('');
                        }}
                    />
                </label>
            </div>

            <div className="min-h-0 overflow-y-auto px-2 pb-2">
                {found ? (
                    <ul className="flex flex-col gap-0.5">
                        {found.map(({ kind, group }) => (
                            <li
                                key={kind}
                                role="button"
                                tabIndex={0}
                                title={STEPS[kind].help}
                                data-dragging={draggingKind === kind || undefined}
                                className="flex cursor-grab touch-none items-center gap-3 rounded-[10px] p-2 outline-none select-none hover:bg-black/[0.04] focus-visible:ring-1 focus-visible:ring-(--ds-ring) active:cursor-grabbing data-dragging:opacity-50 dark:hover:bg-[#1f1f1f]"
                                onPointerDown={(e) => onItemPointerdown(kind, e)}
                                onKeyDown={(e) => onKey(kind, e)}
                            >
                                <span className="flex size-[30px] shrink-0 items-center justify-center rounded-[8px] border-[0.5px] border-[#e0e0e0] bg-white text-fg-secondary dark:border-[#323232] dark:bg-[#202020]">
                                    <FilledIcon name={group.icon} />
                                </span>
                                <span className="flex min-w-0 flex-1 flex-col">
                                    <span className="truncate text-[13px]/[18px] font-medium tracking-[-0.01em] text-fg-primary">{STEPS[kind].title}</span>
                                    <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">{STEPS[kind].description}</span>
                                </span>
                            </li>
                        ))}
                        {found.length === 0 ? <li className="px-2 py-6 text-center text-[13px]/5 text-fg-muted">{trans('No step like that.')}</li> : null}
                    </ul>
                ) : (
                    <ul className="flex flex-col gap-0.5">
                        {groups.map((group) => (
                            <li key={group.key}>
                                <button
                                    type="button"
                                    className={cn(
                                        'group/row flex w-full cursor-pointer items-center gap-3 rounded-[10px] p-2 text-left outline-none hover:bg-black/[0.04] focus-visible:ring-1 focus-visible:ring-(--ds-ring) dark:hover:bg-[#1f1f1f]',
                                        opened === group.key && 'bg-black/[0.04] dark:bg-[#1f1f1f]',
                                    )}
                                    aria-expanded={opened === group.key}
                                    onClick={() => toggle(group.key)}
                                >
                                    <span className="flex size-[30px] shrink-0 items-center justify-center rounded-[8px] border-[0.5px] border-[#e0e0e0] bg-white text-fg-secondary dark:border-[#323232] dark:bg-[#202020]">
                                        <FilledIcon name={group.icon} />
                                    </span>
                                    <span className="flex min-w-0 flex-1 flex-col">
                                        <span className="text-[13px]/[18px] font-medium tracking-[-0.01em] text-fg-primary">{group.label}</span>
                                        <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">{group.description}</span>
                                    </span>
                                    <span
                                        className={cn(
                                            'flex size-7 shrink-0 items-center justify-center rounded-[7px] border-[0.5px] border-[#dcdcdc] text-fg-secondary shadow-[0_1px_2px_rgb(0_0_0/0.15)] transition-transform group-hover/row:bg-white dark:border-[#333] dark:bg-[#1c1c1c] dark:shadow-[0_1px_2px_rgb(0_0_0/0.5)] dark:group-hover/row:bg-[#272727]',
                                            opened === group.key && 'bg-white dark:bg-[#272727]',
                                        )}
                                    >
                                        <FilledIcon name="chevron-right" className={cn('transition-transform duration-150', opened === group.key && 'rotate-90')} />
                                    </span>
                                </button>
                                {openGroup?.key === group.key ? (
                                    <ul className="mt-0.5 mb-1.5 ml-[23px] flex flex-col gap-0.5 border-l-[0.5px] border-edge-row pl-3">
                                        {group.kinds.map((kind) => (
                                            <li
                                                key={kind}
                                                role="button"
                                                tabIndex={0}
                                                title={STEPS[kind].help}
                                                data-dragging={draggingKind === kind || undefined}
                                                className="flex cursor-grab touch-none flex-col rounded-[8px] px-2 py-1.5 outline-none select-none hover:bg-black/[0.04] focus-visible:ring-1 focus-visible:ring-(--ds-ring) active:cursor-grabbing data-dragging:opacity-50 dark:hover:bg-[#1f1f1f]"
                                                onPointerDown={(e) => onItemPointerdown(kind, e)}
                                                onKeyDown={(e) => onKey(kind, e)}
                                            >
                                                <span className="text-[13px]/[18px] font-medium tracking-[-0.01em] text-fg-primary">{STEPS[kind].title}</span>
                                                <span className="text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">{STEPS[kind].description}</span>
                                            </li>
                                        ))}
                                    </ul>
                                ) : null}
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </aside>
    );
}
