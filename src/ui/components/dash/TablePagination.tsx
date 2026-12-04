import { Check, ChevronLeft, ChevronRight } from 'lucide-react';
import ToolbarButton from '@/ui/components/dash/ToolbarButton';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { PAGE_SIZES } from '@/ui/composables/usePagination';
import { trans } from '@/ui/lib/i18n';

const step =
    'flex size-8 cursor-pointer items-center justify-center rounded-[8px] border-[0.5px] border-edge-control bg-surface-control text-fg-secondary transition-colors duration-150 hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring) disabled:cursor-default disabled:opacity-40 disabled:hover:text-fg-secondary';

export default function TablePagination({
    total,
    pages,
    page,
    onPageChange,
    pageSize,
    onPageSizeChange,
}: {
    total: number;
    pages: number;
    page: number;
    onPageChange: (page: number) => void;
    pageSize: number;
    onPageSizeChange: (size: number) => void;
}) {
    if (!(total > PAGE_SIZES[0]!)) return null;

    const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
    const to = Math.min(total, page * pageSize);

    return (
        <nav
            className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t-[0.5px] border-edge px-5 py-3 font-ui text-[13px]/5 tracking-[-0.01em]"
            aria-label={trans('Pages')}
        >
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <ToolbarButton menu>
                        <span className="text-fg-muted">{trans('Show')}</span>
                        <span className="tabular-nums">{pageSize}</span>
                    </ToolbarButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="ds-modal min-w-36 font-ui" align="start">
                    <DropdownMenuLabel className="text-[11.5px]/4 font-medium text-fg-muted">{trans('Rows on a page')}</DropdownMenuLabel>
                    {PAGE_SIZES.map((size) => (
                        <DropdownMenuItem key={size} className="tabular-nums" onSelect={() => onPageSizeChange(size)}>
                            {size}
                            {size === pageSize ? <Check className="ml-auto size-3.5" /> : null}
                        </DropdownMenuItem>
                    ))}
                </DropdownMenuContent>
            </DropdownMenu>

            <span className="text-fg-tertiary tabular-nums" aria-live="polite">
                {trans(':from to :to of :total', { from: String(from), to: String(to), total: String(total) })}
            </span>

            <div className="ml-auto flex items-center gap-2">
                <span className="text-fg-muted tabular-nums max-sm:hidden">{trans('Page :page of :pages', { page: String(page), pages: String(pages) })}</span>
                <button type="button" className={step} disabled={page <= 1} aria-label={trans('Previous page')} onClick={() => onPageChange(page - 1)}>
                    <ChevronLeft className="size-4" strokeWidth={2} />
                </button>
                <button type="button" className={step} disabled={page >= pages} aria-label={trans('Next page')} onClick={() => onPageChange(page + 1)}>
                    <ChevronRight className="size-4" strokeWidth={2} />
                </button>
            </div>
        </nav>
    );
}
