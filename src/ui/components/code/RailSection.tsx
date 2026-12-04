/** resources/js/components/code/RailSection.vue */
import type { ReactNode } from 'react';
import { cn } from '@/ui/lib/utils';

export default function RailSection({ title, first = false, quiet = false, aside, children }: { title: string; first?: boolean; quiet?: boolean; aside?: ReactNode; children?: ReactNode }) {
    return (
        <section className={cn('flex flex-col gap-2.5', first ? 'pb-5' : 'border-t-[0.5px] border-edge-tabs py-5')}>
            <div className="flex h-6.5 items-center gap-2">
                <h2 className={cn('text-[13px]/5 font-medium', quiet ? 'text-fg-tertiary' : 'text-fg-primary')}>{title}</h2>
                <span className="grow" />
                {aside}
            </div>
            {children}
        </section>
    );
}
