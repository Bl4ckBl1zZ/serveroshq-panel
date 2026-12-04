/** resources/js/components/workspace/WorkspacePageSkeleton.vue */
import { trans } from '@/ui/lib/i18n';

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

export default function WorkspacePageSkeleton() {
    return (
        <div className="flex min-h-full flex-col pb-10" aria-busy="true" aria-label={trans('Loading workspace')}>
            <div className="flex items-center gap-2.5 px-4 pt-4.5 pb-4 sm:px-6">
                <span className="shimmer h-6 w-40 rounded-md" />
                <span className="shimmer h-4 w-36 rounded-[5px]" />
                <span className="shimmer ml-auto h-8 w-36 rounded-[6px]" />
            </div>

            <div className="flex flex-col gap-8 px-4 sm:px-6">
                <div className="grid items-start gap-4 lg:grid-cols-2">
                    <div className="grid gap-3 sm:grid-cols-2">
                        {range(6).map((tile) => (
                            <div key={tile} className="flex flex-col gap-3 rounded-[10px] border border-(--ds-border) bg-(--ds-frame) px-4 py-4">
                                <span className="shimmer h-3 w-20 rounded-[4px]" />
                                <span className="shimmer h-4 w-28 rounded-[4px]" />
                            </div>
                        ))}
                    </div>

                    <div className="flex flex-col overflow-hidden rounded-[10px] border border-(--ds-border) bg-(--ds-card)">
                        <div className="flex h-13 items-center border-b border-(--ds-border) px-4">
                            <span className="shimmer h-4 w-24 rounded-[4px]" />
                        </div>
                        {range(4).map((row) => (
                            <div key={row} className="flex items-center gap-3 border-b border-(--ds-divider) px-4 py-3.5 last:border-b-0">
                                <span className="shimmer size-4.5 rounded-full" />
                                <span className="shimmer h-3.5 w-48 rounded-[4px]" />
                            </div>
                        ))}
                    </div>
                </div>

                <div className="flex flex-col gap-4">
                    <span className="shimmer h-4 w-32 rounded-[4px]" />
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-6">
                        {range(6).map((option) => (
                            <div key={option} className="flex items-start gap-3 rounded-[10px] border border-(--ds-border) bg-(--ds-frame) p-3.5">
                                <span className="shimmer size-8 shrink-0 rounded-lg" />
                                <div className="flex grow flex-col gap-2 pt-0.5">
                                    <span className="shimmer h-3.5 w-20 rounded-[4px]" />
                                    <span className="shimmer h-3 w-28 rounded-[4px]" />
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            </div>
        </div>
    );
}
