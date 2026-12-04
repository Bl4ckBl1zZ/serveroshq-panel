/** resources/js/components/code/RailNote.vue */
import type { ReactNode } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { cn } from '@/ui/lib/utils';

export default function RailNote({ icon, title, amber = false, children }: { icon: FilledIconName; title: string; amber?: boolean; children?: ReactNode }) {
    return (
        <div className="flex items-start gap-2.5">
            <span className={cn('flex size-5 shrink-0 items-center justify-center rounded-[9px]', amber ? 'bg-[rgb(245_168_51/0.14)] text-[#c27c12] dark:text-[#f5a833]' : 'bg-edge-row text-fg-secondary')}>
                <FilledIcon name={icon} size={12} />
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-px">
                <p className="text-[13px]/5 text-fg-primary">{title}</p>
                <p className="text-[12px]/[18px] text-fg-tertiary">{children}</p>
            </div>
        </div>
    );
}
