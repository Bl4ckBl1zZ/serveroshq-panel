/** resources/js/components/workflows/SimpleAddMenu.vue */
import { Plus } from 'lucide-react';
import { Fragment } from 'react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { cn } from '@/ui/lib/utils';
import { STEP_GROUPS, STEPS } from './kinds';
import type { StepKind } from './kinds';
import { PLAIN } from './simple';

export default function SimpleAddMenu({ label, prominent, className, onPick }: { label: string; prominent?: boolean; className?: string; onPick: (kind: StepKind) => void }) {
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <button
                    type="button"
                    className={cn(
                        'flex w-fit cursor-pointer items-center focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)',
                        prominent
                            ? 'gap-2 rounded-[10px] border border-dashed border-(--ds-border-strong) px-3.5 py-2.5 text-[13px]/5 font-medium text-(--ds-text-secondary) hover:border-(--ds-border-hover) hover:bg-(--ds-hover) hover:text-(--ds-text)'
                            : 'gap-1.5 rounded-md px-1.5 py-1 text-[12.5px]/5 text-(--ds-text-muted) hover:bg-(--ds-hover) hover:text-(--ds-text)',
                        className,
                    )}
                >
                    <Plus className={prominent ? 'size-4' : 'size-3.5'} />
                    {label}
                </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="ds-modal max-h-96 min-w-60 overflow-y-auto font-ui" align="start">
                {STEP_GROUPS.map((group, g) => (
                    <Fragment key={group.label}>
                        {g > 0 ? <DropdownMenuSeparator /> : null}
                        <DropdownMenuLabel className="text-[11px] text-(--ds-text-faint)">{group.label}</DropdownMenuLabel>
                        {group.kinds.map((kind) => {
                            const Icon = STEPS[kind].icon;

                            return (
                                <DropdownMenuItem key={kind} onSelect={() => onPick(kind)}>
                                    <Icon className="size-4" />
                                    {PLAIN[kind]}
                                </DropdownMenuItem>
                            );
                        })}
                    </Fragment>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
