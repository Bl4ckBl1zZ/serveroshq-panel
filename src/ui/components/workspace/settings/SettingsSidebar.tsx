'use client';

/** resources/js/components/workspace/settings/SettingsSidebar.vue */
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import SectionLabel from '@/ui/components/dash/SectionLabel';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import SettingsNavIcon from '@/ui/components/workspace/settings/SettingsNavIcon';
import { prefetchProps, type Group, type Result } from '@/ui/components/workspace/settingsNav';
import { trans } from '@/ui/lib/i18n';
import { Link, router } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

const row =
    'flex h-[30px] w-full shrink-0 items-center gap-[11px] rounded-[8px] px-2.5 text-[13px]/5 tracking-[-0.01em] transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)';

function search(groups: Group[], query: string): Result[] {
    const words = query.trim().toLowerCase().split(/\s+/);
    const matches = (...text: (string | null | undefined)[]): boolean => {
        const haystack = text.join(' ').toLowerCase();

        return words.every((word) => haystack.includes(word));
    };

    const pages: Result[] = [];
    const sections: Result[] = [];

    for (const group of groups) {
        for (const item of group.items) {
            if (matches(item.label, group.label, item.keywords)) {
                pages.push({
                    key: item.href,
                    label: item.label,
                    page: group.inSidebar ? null : group.label,
                    icon: item.icon,
                    href: item.href,
                });
            }

            for (const section of item.sections) {
                if (matches(section.label, item.label, section.keywords)) {
                    sections.push({
                        key: `${item.href}#${section.anchor}`,
                        label: section.label,
                        page: item.label,
                        icon: item.icon,
                        href: `${item.href}#${section.anchor}`,
                    });
                }
            }
        }
    }

    return [...pages, ...sections];
}

export default function SettingsSidebar({
    groups,
    backHref,
    backLabel,
    inline = false,
}: {
    groups: Group[];
    backHref: string;
    backLabel: string;
    /** In the page on the new dashboard, beside the settings: no way back, the sidebar is still there. */
    inline?: boolean;
}) {
    const [query, setQuery] = useState('');
    const [selected, setSelected] = useState(0);
    const searchInput = useRef<HTMLInputElement>(null);
    const searching = query.trim() !== '';
    const sidebarGroups = groups.filter((group) => group.inSidebar && group.items.length > 0);
    const results = search(groups, query);

    // watch(query, () => selected = 0)
    function changeQuery(value: string): void {
        setQuery(value);
        setSelected(0);
    }

    function onSearchKeydown(event: ReactKeyboardEvent<HTMLInputElement>): void {
        const count = results.length;

        if (event.key === 'Escape') {
            changeQuery('');
        } else if (event.key === 'ArrowDown' && count) {
            event.preventDefault();
            setSelected((selected + 1) % count);
        } else if (event.key === 'ArrowUp' && count) {
            event.preventDefault();
            setSelected((selected - 1 + count) % count);
        } else if (event.key === 'Enter' && count) {
            event.preventDefault();
            router.visit(results[selected].href);
        }
    }

    useEffect(() => {
        function onKeydown(event: KeyboardEvent): void {
            const target = event.target as HTMLElement | null;
            const typing = target?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target?.tagName ?? '');

            if (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey) {
                event.preventDefault();
                searchInput.current?.focus();
            }
        }

        window.addEventListener('keydown', onKeydown);
        const stopNavigate = router.on('navigate', () => {
            setQuery('');
            setSelected(0);
        });

        return () => {
            window.removeEventListener('keydown', onKeydown);
            stopNavigate();
        };
    }, []);

    return (
        <div className={cn('flex min-h-0 flex-col gap-0.5 font-ui', !inline && 'h-full overflow-y-auto px-3 pb-4')}>
            {!inline ? (
                <Link
                    href={backHref}
                    prefetch
                    cacheFor={['15s', '60s']}
                    className="group/back flex h-14 shrink-0 items-center gap-2 rounded-[8px] pl-2 focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-(--ds-ring)"
                >
                    <FilledIcon name="chevron-right" className="rotate-180 text-fg-tertiary transition-colors group-hover/back:text-fg-secondary" />
                    <span className="truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-secondary transition-colors group-hover/back:text-fg-primary">{backLabel}</span>
                </Link>
            ) : null}

            <label className="flex h-[30px] shrink-0 cursor-text items-center gap-2 rounded-[7px] border-[0.5px] border-edge-row bg-surface-well px-[9px] shadow-[inset_0_1px_2px_rgb(0_0_0/0.4)] focus-within:border-edge-checkbox-hover">
                <FilledIcon name="search-fill" size={14} className="text-fg-muted" />
                <span className="sr-only">{trans('Search settings')}</span>
                <input
                    ref={searchInput}
                    value={query}
                    onChange={(event) => changeQuery(event.target.value)}
                    type="search"
                    placeholder={trans('Search settings')}
                    role="combobox"
                    aria-controls="settings-nav"
                    aria-expanded={searching}
                    aria-activedescendant={searching && results.length ? `settings-result-${selected}` : undefined}
                    className="h-full min-w-0 grow bg-transparent text-[12.5px]/4 tracking-[-0.005em] text-fg-primary outline-none placeholder:text-fg-faint [&::-webkit-search-cancel-button]:hidden"
                    onKeyDown={onSearchKeydown}
                />
                <kbd className="flex h-[18px] shrink-0 items-center rounded-[4px] border-[0.5px] border-edge-control bg-surface-raised px-[5px] font-ui-mono text-[11px]/3.5 text-fg-tertiary dark:bg-[#1f1f1f]" aria-hidden="true">
                    /
                </kbd>
            </label>

            <nav id="settings-nav" aria-label={trans('Settings')} className="flex flex-col gap-0.5">
                {searching ? (
                    results.length ? (
                        <ul role="listbox" aria-label={trans('Search settings')} className="mt-2.5 flex flex-col gap-0.5">
                            {results.map((result, index) => (
                                <li id={`settings-result-${index}`} key={result.key} role="option" aria-selected={index === selected}>
                                    <Link
                                        href={result.href}
                                        className={cn(row, index === selected ? 'bg-surface-raised text-fg-primary' : 'text-fg-tertiary hover:bg-surface-hover hover:text-fg-secondary')}
                                        tabIndex={-1}
                                        onMouseEnter={() => setSelected(index)}
                                    >
                                        <SettingsNavIcon icon={result.icon} className="text-fg-tertiary" />
                                        <span className="min-w-0 flex-1 truncate">{result.label}</span>
                                        {result.page ? <span className="max-w-20 shrink-0 truncate text-[12px]/4 text-fg-faint">{result.page}</span> : null}
                                    </Link>
                                </li>
                            ))}
                        </ul>
                    ) : (
                        <p className="mt-2.5 px-2.5 text-[13px]/5 text-fg-muted">{trans('Nothing in settings matches that.')}</p>
                    )
                ) : (
                    sidebarGroups.map((group) => (
                        <div key={group.key} className="mt-2.5 flex flex-col gap-0.5">
                            <SectionLabel>{group.label}</SectionLabel>
                            {group.items.map((link) => (
                                <Link
                                    key={link.href}
                                    href={link.href}
                                    {...prefetchProps(link)}
                                    className={cn(row, link.current ? 'bg-surface-raised font-medium text-fg-primary' : 'group/link text-fg-tertiary hover:bg-surface-hover hover:text-fg-secondary')}
                                    aria-current={link.current ? 'page' : undefined}
                                >
                                    <SettingsNavIcon icon={link.icon} className="text-fg-tertiary" />
                                    <span className="min-w-0 flex-1 truncate">{link.label}</span>
                                </Link>
                            ))}
                        </div>
                    ))
                )}
            </nav>
        </div>
    );
}
