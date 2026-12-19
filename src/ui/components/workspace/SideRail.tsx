import type { ComponentProps } from 'react';

export default function SideRail(props: ComponentProps<'aside'>) {
    return (
        <div className="w-full shrink-0 border-edge-tabs max-xl:border-t-[0.5px] xl:w-[316px] xl:border-l-[0.5px]">
            <aside className="flex flex-col gap-[22px] p-5 xl:sticky xl:top-0 xl:max-h-[calc(100dvh-3.5rem)] xl:overflow-y-auto" {...props} />
        </div>
    );
}
