import type { ComponentProps } from 'react';

// The column beside a page's main content (Usage, links, backups, ...). On wide
// screens it stays in view while the main column scrolls, and scrolls by itself
// when it is taller than the window. The layout sets --rail-offset to the space
// above and below the scrolling area. On narrow screens it stacks below.

export default function SideRail(props: ComponentProps<'aside'>) {
    return (
        <div className="w-full shrink-0 border-edge-tabs max-xl:border-t-[0.5px] xl:w-[316px] xl:border-l-[0.5px]">
            <aside className="flex flex-col gap-[22px] p-5 xl:sticky xl:top-0 xl:max-h-[calc(100dvh-var(--rail-offset,7rem))] xl:overflow-y-auto" {...props} />
        </div>
    );
}
