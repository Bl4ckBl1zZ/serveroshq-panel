/** resources/js/components/workspace/PageLoadingSkeleton.vue */
import type { Ref } from 'react';
import type { PageShape } from '@/ui/composables/usePageLoading';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

const widths = [38, 52, 44, 60, 41, 48, 56, 36, 50, 45, 58, 40];

// The outline of the page on its way: a list (tabs, toolbar, table) or one thing's own page
// (its name, tabs, then cards beside a rail).
export default function PageLoadingSkeleton({ shape = 'list', className, ref }: { shape?: PageShape; className?: string; ref?: Ref<HTMLDivElement> }) {
    return (
        <div ref={ref} className={cn('flex flex-col bg-surface-main', className)} role="status" aria-busy="true" aria-label={trans('Loading')}>
            {shape === 'detail' ? (
                <>
                    <div className="flex h-[60px] shrink-0 items-center gap-3 px-5">
                        <span className="shimmer h-6 w-44 rounded-[6px]" />
                        <span className="shimmer h-5 w-14 rounded-[6px]" />
                        <span className="shimmer ml-auto h-6 w-24 rounded-full max-sm:hidden" />
                    </div>
                    <div className="flex h-[44px] shrink-0 items-center gap-5 border-b-[0.5px] border-edge-tabs px-5">
                        {range(5).map((tab) => (
                            <span key={tab} className="shimmer h-4 w-20 rounded-[5px]" />
                        ))}
                    </div>
                    <div className="flex min-h-0 flex-1 gap-5 p-5">
                        <div className="flex min-w-0 flex-1 flex-col gap-3">
                            {[128, 172, 148, 220].map((height, card) => (
                                <div key={card} className="flex shrink-0 flex-col gap-4 rounded-[14px] border-[0.5px] border-edge p-5" style={{ height: `${height}px` }}>
                                    <span className="shimmer h-4 w-28 rounded-[5px]" />
                                    <span className="shimmer h-3.5 w-3/5 rounded-[4px]" />
                                    <span className="shimmer h-3.5 w-2/5 rounded-[4px]" />
                                </div>
                            ))}
                        </div>
                        <div className="flex w-[236px] shrink-0 flex-col gap-4 max-xl:hidden">
                            <span className="shimmer h-4 w-20 rounded-[5px]" />
                            {range(7).map((line) => (
                                <span
                                    key={line}
                                    className="shimmer h-3.5 rounded-[4px]"
                                    style={{
                                        width: `${[78, 60, 70, 52, 82, 64, 48][line - 1]}%`,
                                    }}
                                />
                            ))}
                        </div>
                    </div>
                </>
            ) : (
                <>
                    <div className="flex h-[44px] shrink-0 items-center gap-5 border-b-[0.5px] border-edge-tabs px-5">
                        <span className="shimmer h-4 w-28 rounded-[5px]" />
                        <span className="shimmer h-4 w-24 rounded-[5px]" />
                        <span className="shimmer h-4 w-20 rounded-[5px] max-sm:hidden" />
                    </div>
                    <div className="flex h-[56px] shrink-0 items-center gap-2 px-5">
                        <span className="shimmer h-8 w-56 rounded-[8px]" />
                        <span className="shimmer h-8 w-20 rounded-[8px] max-sm:hidden" />
                        <span className="shimmer h-8 w-20 rounded-[8px] max-sm:hidden" />
                        <span className="shimmer ml-auto h-3.5 w-28 rounded-[4px] max-md:hidden" />
                    </div>
                    <div className="flex h-[41px] shrink-0 items-center gap-10 border-y-[0.5px] border-edge px-5">
                        <span className="shimmer h-3 w-20 rounded-[4px]" />
                        <span className="shimmer h-3 w-24 rounded-[4px] max-sm:hidden" />
                        <span className="shimmer h-3 w-16 rounded-[4px] max-md:hidden" />
                        <span className="shimmer h-3 w-20 rounded-[4px] max-lg:hidden" />
                    </div>
                    {widths.map((width, row) => (
                        <div key={row} className="flex h-[52px] shrink-0 items-center gap-3 border-b-[0.5px] border-edge-row px-5">
                            <span className="shimmer size-4 shrink-0 rounded-[5px]" />
                            <span className="shimmer h-3.5 rounded-[4px]" style={{ width: `${width * 0.4}%` }} />
                            <span className="shimmer ml-[6%] h-3.5 w-[12%] rounded-[4px] max-sm:hidden" />
                            <span className="shimmer ml-[4%] h-3.5 w-[10%] rounded-[4px] max-md:hidden" />
                            <span className="shimmer ml-auto h-3.5 w-16 rounded-[4px]" />
                        </div>
                    ))}
                </>
            )}
        </div>
    );
}
