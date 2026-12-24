/* eslint-disable @next/next/no-img-element -- a person's own picture, as in the Vue component */
/** resources/js/components/admin/AdminSearch.vue */
import { useEffect, useId, useRef, useState } from 'react';
import type { ComponentType, KeyboardEvent } from 'react';
import { useAdminNav } from '@/ui/components/admin/adminNav';
import type { AdminNav } from '@/ui/components/admin/adminNav';
import ReIcon from '@/ui/components/icons/ReIcon';
import type { ReiconName } from '@/ui/components/icons/reicons';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { router, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

// The admin's search, from the top bar or ⌘K: jump to a page, or open People, Workspaces or
// Machines already narrowed down to what you typed (their lists read ?q=). When a package gives
// admin a search address (the adminSearch prop), the people, workspaces and machines that match
// show up here as you type, and open straight to their page.

type Command = {
    id: string;
    group: string;
    label: string;
    hint?: string;
    reicon?: ReiconName;
    icon?: ComponentType<{ className?: string; strokeWidth?: number | string }>;
    avatar?: { src: string | null; initial: string };
    href: string;
    external?: boolean;
};

export type Found = {
    people: { id: number; name: string; email: string; avatar: string | null }[];
    workspaces: { id: number; name: string; slug: string; owner: string | null }[];
    machines: { id: number; name: string; ip: string | null; workspace: string | null }[];
};

const finders = [
    { key: 'people', label: 'People', path: '/admin/users', reicon: 'people' },
    { key: 'workspaces', label: 'Workspaces', path: '/admin/workspaces', reicon: 'grid' },
    { key: 'machines', label: 'Machines', path: '/admin/machines', reicon: 'server' },
] as const;

export function adminCommands(nav: AdminNav, query: string, found: Found | null): Command[] {
    const q = query.trim();
    const needle = q.toLowerCase();
    const pages = nav.all
        .filter(({ leaf, group }) => !needle || `${leaf.label} ${group ?? ''}`.toLowerCase().includes(needle))
        .map(({ leaf, group }) => ({
            id: `page-${leaf.key}`,
            group: 'Pages',
            label: leaf.label,
            hint: group ?? undefined,
            reicon: leaf.reicon,
            icon: typeof leaf.icon === 'string' ? undefined : leaf.icon,
            href: leaf.href,
            // As the sidebar's own row does: Pulse isn't a page of this frame.
            external: leaf.external,
        }));
    const tools = nav.tools
        .filter((leaf) => needle && leaf.label.toLowerCase().includes(needle))
        .map((leaf) => ({
            id: `tool-${leaf.key}`,
            group: 'Pages',
            label: leaf.label,
            hint: 'Opens in a new tab',
            icon: typeof leaf.icon === 'string' ? undefined : leaf.icon,
            href: leaf.href,
            external: true,
        }));
    if (!q) return [...pages, ...tools];

    const finds = finders
        .filter((finder) => nav.all.some(({ leaf }) => leaf.key === finder.key))
        .map((finder) => ({
            id: `find-${finder.key}`,
            group: 'Find',
            label: `${finder.label} matching “${q}”`,
            reicon: finder.reicon,
            href: `${finder.path}?q=${encodeURIComponent(q)}`,
        }));

    const records: Command[] = [
        ...(found?.people ?? []).map((person) => ({
            id: `person-${person.id}`,
            group: 'People',
            label: person.name,
            hint: person.email,
            avatar: { src: person.avatar, initial: person.name.charAt(0).toUpperCase() },
            href: `/admin/users/${person.id}`,
        })),
        ...(found?.workspaces ?? []).map((workspace) => ({
            id: `workspace-${workspace.id}`,
            group: 'Workspaces',
            label: workspace.name,
            hint: workspace.owner ?? workspace.slug,
            reicon: 'grid' as const,
            href: `/admin/workspaces/${workspace.id}`,
        })),
        ...(found?.machines ?? []).map((machine) => ({
            id: `machine-${machine.id}`,
            group: 'Machines',
            label: machine.name,
            hint: [machine.ip, machine.workspace].filter(Boolean).join(' · '),
            reicon: 'server' as const,
            href: `/admin/machines?q=${encodeURIComponent(machine.name)}`,
        })),
    ];

    // With a query, the people and workspaces it finds are usually the point, so they come first.
    return [...records, ...pages, ...tools, ...finds];
}

const kbd = 'flex h-[18px] min-w-[18px] items-center justify-center rounded-[5px] border-[0.5px] border-edge-control px-1 font-ui text-[11px]/3.5 text-fg-tertiary';

export default function AdminSearch({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="ds-modal top-[18%] translate-y-0 gap-0 overflow-hidden p-0 font-ui text-fg-primary sm:max-w-[600px]" showCloseButton={false}>
                <DialogTitle className="sr-only">Search admin</DialogTitle>
                <DialogDescription className="sr-only">{' Jump to an admin page, or find people, workspaces and machines. '}</DialogDescription>
                {/* The content mounts on each open, so the query starts empty like the Vue watch(open) reset. */}
                <Palette close={() => onOpenChange(false)} />
            </DialogContent>
        </Dialog>
    );
}

function Palette({ close }: { close: () => void }) {
    const page = usePage<{ adminSearch?: string | null }>();
    const nav = useAdminNav();
    const [query, setQuery] = useState('');
    const [found, setFound] = useState<Found | null>(null);
    const [activeIndex, setActiveIndex] = useState(0);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const asked = useRef(0);
    const listId = useId();

    useEffect(() => () => clearTimeout(timer.current), []);

    // Ask the server once typing pauses; an answer to an older question is dropped.
    function changeQuery(value: string): void {
        setQuery(value);
        setActiveIndex(0);
        clearTimeout(timer.current);
        const ask = ++asked.current;
        const q = value.trim();
        const url = page.props.adminSearch;
        if (!url || q.length < 2) {
            setFound(null);
            return;
        }
        timer.current = setTimeout(async () => {
            try {
                const response = await fetch(`${url}?q=${encodeURIComponent(q)}`, { headers: { Accept: 'application/json' } });
                if (!response.ok) return;
                const body = (await response.json()) as Found;
                if (ask === asked.current) setFound(body);
            } catch {
                // Offline: the pages still match.
            }
        }, 140);
    }

    const results = adminCommands(nav, query, found);

    const grouped: { group: string; items: { command: Command; index: number }[] }[] = [];
    results.forEach((command, index) => {
        const section = grouped.find((s) => s.group === command.group);
        if (section) section.items.push({ command, index });
        else grouped.push({ group: command.group, items: [{ command, index }] });
    });

    function run(command: Command | undefined): void {
        if (!command) return;
        close();
        if (command.external) window.open(command.href, '_blank', 'noopener');
        else router.visit(command.href);
    }

    function onInputKeydown(event: KeyboardEvent<HTMLInputElement>): void {
        const count = results.length;
        if (event.key === 'ArrowDown' && count) {
            event.preventDefault();
            setActiveIndex((activeIndex + 1) % count);
        } else if (event.key === 'ArrowUp' && count) {
            event.preventDefault();
            setActiveIndex((activeIndex - 1 + count) % count);
        } else if (event.key === 'Enter') {
            event.preventDefault();
            run(results[activeIndex]);
        }
    }

    return (
        <>
            <label className="flex h-[52px] items-center gap-3 border-b-[0.5px] border-edge-row px-4">
                <ReIcon name="search-outline" size={17} className="shrink-0 text-fg-muted" />
                <span className="sr-only">Search admin</span>
                <input
                    value={query}
                    onChange={(event) => changeQuery(event.target.value)}
                    autoFocus
                    type="text"
                    role="combobox"
                    aria-expanded="true"
                    aria-controls={listId}
                    aria-activedescendant={results.length ? `admin-command-${activeIndex}` : undefined}
                    autoComplete="off"
                    spellCheck="false"
                    placeholder="Search pages, or find a person, workspace or machine…"
                    className="h-full min-w-0 grow bg-transparent text-[14.5px] tracking-[-0.01em] text-fg-primary outline-none placeholder:text-fg-faint"
                    onKeyDown={onInputKeydown}
                />
            </label>

            <div id={listId} role="listbox" aria-label="Results" className="max-h-[min(420px,56vh)] scroll-py-2 overflow-y-auto p-2">
                {results.length === 0 ? <p className="px-3 py-10 text-center text-[13px]/5 text-fg-muted">{`Nothing matches “${query}”.`}</p> : null}

                {grouped.map((section, sectionIndex) => (
                    <div key={section.group} className={cn(sectionIndex > 0 && 'mt-2')}>
                        <p className="px-2.5 pt-1.5 pb-1 text-[11.5px]/4 font-medium text-fg-muted" aria-hidden="true">
                            {section.group}
                        </p>
                        {section.items.map(({ command, index }) => {
                            const Icon = command.icon;

                            return (
                                <div
                                    id={`admin-command-${index}`}
                                    key={command.id}
                                    role="option"
                                    aria-selected={index === activeIndex}
                                    className={cn(
                                        'flex h-9 cursor-pointer items-center gap-3 rounded-[8px] px-2.5 text-[13.5px]/5 tracking-[-0.005em]',
                                        index === activeIndex ? 'bg-black/[0.055] text-fg-primary dark:bg-white/[0.075]' : 'text-fg-secondary',
                                    )}
                                    onMouseMove={() => setActiveIndex(index)}
                                    onClick={() => run(command)}
                                >
                                    <span className={cn('flex size-4 shrink-0 items-center justify-center', index === activeIndex ? 'text-fg-primary' : 'text-fg-muted')} aria-hidden="true">
                                        {command.avatar ? (
                                            <span className="flex size-4 items-center justify-center overflow-hidden rounded-full bg-surface-avatar text-[9px]/none font-medium">
                                                {command.avatar.src ? <img src={command.avatar.src} alt="" className="size-full object-cover" /> : command.avatar.initial}
                                            </span>
                                        ) : command.reicon ? (
                                            <ReIcon name={command.reicon} size={16} />
                                        ) : Icon ? (
                                            <Icon className="size-4" strokeWidth={1.6} />
                                        ) : null}
                                    </span>
                                    <span className="min-w-0 truncate">{command.label}</span>
                                    {command.hint ? <span className="ml-auto min-w-0 shrink truncate pl-3 text-[12px]/4 text-fg-muted">{command.hint}</span> : null}
                                </div>
                            );
                        })}
                    </div>
                ))}
            </div>

            <div className="flex h-10 items-center gap-4 border-t-[0.5px] border-edge-row px-4 text-[11.5px]/4 text-fg-muted pointer-coarse:hidden" aria-hidden="true">
                <span className="flex items-center gap-1.5">
                    <kbd className={kbd}>↑</kbd>
                    <kbd className={kbd}>↓</kbd>
                    {' Move '}
                </span>
                <span className="flex items-center gap-1.5">
                    <kbd className={kbd}>↵</kbd>
                    {' Open '}
                </span>
                <span className="ml-auto flex items-center gap-1.5">
                    <kbd className={kbd}>Esc</kbd>
                    {' Close '}
                </span>
            </div>
        </>
    );
}
