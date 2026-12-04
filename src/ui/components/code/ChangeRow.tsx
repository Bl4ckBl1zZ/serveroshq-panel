/** resources/js/components/code/ChangeRow.vue */
import CodeDiff from '@/ui/components/code/CodeDiff';
import type { DiffLine } from '@/ui/components/code/yaml';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { cn } from '@/ui/lib/utils';

export type PlanChange = {
    id: string;
    op: 'add' | 'change' | 'remove';
    logo: string | null;
    icon: FilledIconName;
    title: string;
    file: string;
    path: string;
    machine: { id: number; name: string; provider: string | null } | null;
    risk: { tone: 'amber' | 'red'; label: string } | null;
    diff: DiffLine[];
};

const ops = {
    add: {
        sign: '+',
        classes: 'border-[rgb(62_196_109/0.28)] bg-[rgb(62_196_109/0.12)] text-status-live',
    },
    change: {
        sign: '~',
        classes: 'border-[rgb(245_168_51/0.28)] bg-[rgb(245_168_51/0.12)] text-[#c27c12] dark:text-[#f5a833]',
    },
    remove: {
        sign: '−',
        classes: 'border-[rgb(240_105_90/0.28)] bg-[rgb(240_105_90/0.12)] text-status-down',
    },
} as const;

const risks = {
    amber: 'border-[rgb(245_168_51/0.24)] bg-[rgb(245_168_51/0.12)] text-[#c27c12] dark:text-[#f5a833]',
    red: 'border-[rgb(240_105_90/0.24)] bg-[rgb(240_105_90/0.12)] text-status-down',
} as const;

export default function ChangeRow({ change, open = false, onToggle }: { change: PlanChange; open?: boolean; onToggle?: () => void }) {
    return (
        <div className={cn('flex flex-col border-t-[0.5px] border-edge-tabs', open && 'bg-[#f7f7f7] dark:bg-[#1d1d1d]')}>
            <button type="button" className={cn('flex w-full items-center gap-3 px-[18px] py-3 text-left transition-colors duration-150', !open && 'hover:bg-surface-hover')} aria-expanded={open} onClick={() => onToggle?.()}>
                <span className={cn('flex size-5 shrink-0 items-center justify-center rounded-md border-[0.5px] font-ui-mono text-[13px]/4', ops[change.op].classes)} aria-hidden="true">
                    {ops[change.op].sign}
                </span>
                <span className="flex size-6 shrink-0 items-center justify-center rounded-md border-[0.5px] border-[#e2e2e2] bg-white shadow-[0_1px_1.5px_rgb(0_0_0/0.15)] dark:border-[#2d2d2d] dark:bg-surface-raised dark:shadow-[0_1px_1.5px_rgb(0_0_0/0.55)]">
                    {change.logo ? <BrandLogo name={change.logo} size={14} /> : <FilledIcon name={change.icon} className="text-fg-muted" />}
                </span>
                <span className="flex min-w-0 flex-col gap-px">
                    <span className="truncate text-[13px]/5 font-medium text-fg-primary">{change.title}</span>
                    <span className="truncate font-ui-mono text-[11px]/4 text-fg-muted">
                        {change.file}
                        {change.path ? ` › ${change.path}` : null}
                    </span>
                </span>
                <span className="grow" />
                {change.risk ? <span className={cn('hidden shrink-0 rounded-md border-[0.5px] px-2 py-[3px] text-[12px]/4 font-medium sm:inline-flex', risks[change.risk.tone])}>{change.risk.label}</span> : null}
                {change.machine ? (
                    <span className="hidden shrink-0 items-center gap-1.5 rounded-md border-[0.5px] border-edge-strong bg-surface-badge py-[3px] pr-2 pl-[7px] sm:inline-flex dark:border-[#303030]">
                        <BrandLogo name={change.machine.provider} size={11} />
                        <span className="text-[12px]/4 font-medium text-fg-secondary">{change.machine.name}</span>
                    </span>
                ) : null}
                <span className={cn('inline-flex shrink-0 text-fg-secondary transition-transform duration-150', open && 'rotate-90')}>
                    <FilledIcon name="chevron-right" />
                </span>
            </button>

            {open ? (
                <div className="flex flex-col gap-2.5 pr-[18px] pb-4 pl-[18px] sm:pl-[86px]">
                    <CodeDiff file={change.file} lines={change.diff} />
                </div>
            ) : null}
        </div>
    );
}
