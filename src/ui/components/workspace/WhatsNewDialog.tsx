/** resources/js/components/workspace/WhatsNewDialog.vue */
import { ArrowUpRight } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { useWhatsNew } from '@/ui/composables/useWhatsNew';
import { changelogDate, changelogTone } from '@/ui/lib/changelog';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';

export default function WhatsNewDialog() {
    const page = usePage<{ changelogLinks: { page: string; feed: string } }>();
    const { open, setOpen, fresh, latest } = useWhatsNew();

    return (
        <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent className="workspace-panel ds-modal flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 font-ui text-foreground sm:max-w-lg">
                <div className="flex shrink-0 items-start justify-between gap-4 border-b border-(--ds-border) px-5 pt-5 pb-4">
                    <div className="flex flex-col gap-1">
                        <DialogTitle className="text-base/6 font-semibold">{' ' + trans('What’s new') + ' '}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">{' ' + trans('The latest from the ServerOS changelog.') + ' '}</DialogDescription>
                    </div>
                </div>

                {latest.length ? (
                    <ol className="min-h-0 overflow-y-auto">
                        {latest.map((entry, index) => (
                            <li key={entry.id} className={cn('flex flex-col gap-2 px-5 py-4', index > 0 && 'border-t border-(--ds-divider)')}>
                                <div className="flex flex-wrap items-center gap-2">
                                    <span className={cn('rounded-full px-2 py-px text-[11px]/4 font-semibold', changelogTone[entry.category])}>{entry.categoryLabel}</span>
                                    <span className="text-[12px]/4 text-(--ds-text-muted)">{changelogDate(entry.publishedAt)}</span>
                                    {fresh.has(entry.id) ? (
                                        <span className="ml-auto flex items-center gap-1.5 text-[11px]/4 font-medium text-(--ds-blue)">
                                            <span className="size-1.5 rounded-full bg-(--ds-blue)" />
                                            {trans('New') + ' '}
                                        </span>
                                    ) : null}
                                </div>
                                <a
                                    href={entry.url}
                                    target="_blank"
                                    rel="noopener"
                                    className={cn('w-fit rounded text-[15px]/6 font-medium hover:underline hover:underline-offset-4', focusRing)}
                                >
                                    {entry.title}
                                </a>
                                {entry.summary && <p className="text-[13px]/5 text-(--ds-text-muted)">{entry.summary}</p>}
                                <div className="mt-1 flex flex-wrap items-center gap-3">
                                    {entry.linkUrl ? (
                                        /^\/(?![/\\])/.test(entry.linkUrl) ? (
                                            <Link
                                                href={entry.linkUrl}
                                                className={cn('ds-raised-button cursor-pointer text-[12.5px]!', focusRing)}
                                                onClick={() => setOpen(false)}
                                            >
                                                {entry.linkLabel ?? trans('Try it')}
                                            </Link>
                                        ) : (
                                            <a href={entry.linkUrl} target="_blank" rel="noopener" className={cn('ds-raised-button cursor-pointer text-[12.5px]!', focusRing)}>
                                                {entry.linkLabel ?? trans('Try it')}
                                            </a>
                                        )
                                    ) : null}
                                    <a
                                        href={entry.url}
                                        target="_blank"
                                        rel="noopener"
                                        className={cn('flex items-center gap-1 rounded text-[12.5px]/5 text-(--ds-text-muted) hover:text-(--ds-text)', focusRing)}
                                    >
                                        {' ' + trans('Read more')}
                                        <ArrowUpRight className="size-3.5" strokeWidth={1.75} />
                                    </a>
                                </div>
                            </li>
                        ))}
                    </ol>
                ) : (
                    <p className="px-5 py-10 text-center text-[13px]/5 text-(--ds-text-muted)">{' ' + trans('Nothing yet. Updates show up here as they ship.') + ' '}</p>
                )}

                <div className="flex shrink-0 items-center justify-between gap-2 border-t border-(--ds-border) px-5 py-3">
                    <a
                        href={page.props.changelogLinks.feed}
                        target="_blank"
                        rel="noopener"
                        className={cn('rounded text-[12.5px]/5 text-(--ds-text-muted) hover:text-(--ds-text)', focusRing)}
                    >
                        {trans('RSS feed')}
                    </a>
                    <a
                        href={page.props.changelogLinks.page}
                        target="_blank"
                        rel="noopener"
                        className={cn('flex items-center gap-1 rounded text-[12.5px]/5 font-medium text-(--ds-text) hover:underline hover:underline-offset-4', focusRing)}
                    >
                        {' ' + trans('Full changelog')}
                        <ArrowUpRight className="size-3.5" strokeWidth={1.75} />
                    </a>
                </div>
            </DialogContent>
        </Dialog>
    );
}
