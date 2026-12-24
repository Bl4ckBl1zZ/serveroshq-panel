/** resources/js/components/dash/BootLoader.vue */
import serverosMark from '@/ui/components/dash/assets/serveros-mark.svg';
import { cn } from '@/ui/lib/utils';

// The ServerOS mark, a row of pixels lighting up in the website's colours, and a line saying what's
// loading. For a box that's waiting on something slow, like the repositories coming from GitHub.

const colours = ['#ff7cc4', '#ff5fa8', '#e264e6', '#b072ff', '#8a82ff', '#5fa6ff', '#5cc8ff', '#5fa6ff'];

export default function BootLoader({ label, size = 'md', className }: { label: string; size?: 'sm' | 'md'; className?: string }) {
    return (
        <div className={cn('flex flex-col items-center justify-center text-fg-primary', size === 'sm' ? 'gap-3' : 'gap-4', className)} role="status" aria-live="polite">
            <span className={cn('flex', size === 'sm' ? 'h-[23px] w-5' : 'h-[30px] w-[26px]')} aria-hidden="true" dangerouslySetInnerHTML={{ __html: serverosMark }} />
            <span className="flex gap-[3px]" aria-hidden="true">
                {colours.map((colour, index) => (
                    <i key={index} className={cn('boot-loader-px', size === 'sm' ? 'size-[5px]' : 'size-1.5')} style={{ backgroundColor: colour, animationDelay: `${index * 90}ms` }} />
                ))}
            </span>
            <p className="m-0 font-ui-mono text-[12px]/4 tracking-[0.01em] text-fg-muted">{label}</p>
        </div>
    );
}
