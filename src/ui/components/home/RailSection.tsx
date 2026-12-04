/** resources/js/components/home/RailSection.vue */
import type { ReactNode } from 'react';

export default function RailSection({ title, meta, children }: { title: string; meta?: ReactNode; children?: ReactNode }) {
    return (
        <section className="flex w-full flex-col gap-1.5" aria-label={title}>
            <div className="flex h-[26px] items-center gap-2">
                <h2 className="truncate text-[13px]/5 font-medium text-fg-tertiary">{title}</h2>
                {meta !== undefined && meta !== null && meta !== false ? <span className="ml-auto truncate text-[12px]/4 text-fg-muted">{meta}</span> : null}
            </div>
            <div className="flex flex-col gap-0.5">{children}</div>
        </section>
    );
}
