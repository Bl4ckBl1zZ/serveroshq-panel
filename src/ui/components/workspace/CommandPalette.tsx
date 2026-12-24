/** resources/js/components/workspace/CommandPalette.vue */
import { CornerDownLeft, Plus, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ComponentType, KeyboardEvent } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { useWorkspaceNav } from '@/ui/components/workspace/workspaceNav';
import { useUpgradeLink } from '@/ui/composables/useUpgradeLink';
import { useWorkspaceSwitch } from '@/ui/composables/useWorkspaceSwitch';
import { useEventListener } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, usePage } from '@/ui/lib/inertia';
import {
    SolarPulse as Activity,
    SolarCreditCard as CreditCard,
    SolarLayers as Layers,
    SolarLayoutGrid as LayoutGrid,
    SolarScrollText as ScrollText,
    SolarServer as Server,
    SolarUser as User,
    SolarWorkflow as Workflow,
} from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspaceAddress } from '@/ui/lib/workspaceRoute';
import { workspaceInitial, workspaceTileColor } from '@/ui/lib/workspaceTile';
import { home, search } from '@/ui/routes/workspace';
import logsRoutes from '@/ui/routes/workspace/logs';
import monitorsRoutes from '@/ui/routes/workspace/monitors';
import settingsRoutes from '@/ui/routes/workspace/settings';
import workflowsRoutes from '@/ui/routes/workspace/workflows';
import { index as workspacesIndex } from '@/ui/routes/workspaces';
import type { SharedProps, Workspace, WorkspaceSummary } from '@/ui/types';

const GROUPS = ['Machines', 'Services', 'Monitors', 'Workflows', 'Actions', 'Pages', 'Workspaces'] as const;

type Group = (typeof GROUPS)[number];

type IconComponent = ComponentType<{ className?: string; strokeWidth?: number }>;

type Command = {
    id: string;
    group: Group;
    label: string;
    hint?: string;
    icon?: IconComponent;
    filledIcon?: FilledIconName;
    workspace?: WorkspaceSummary;
    run: () => void;
};

type Found = { label: string; hint: string | null; url: string };

const listId = 'command-palette-list';

type Props = {
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    /** Whether it opens itself on ⌘K. The workspace layout does that, so the palette's code can load on first use. */
    manageShortcut?: boolean;
};

export default function CommandPalette({ open = false, onOpenChange, manageShortcut = true }: Props) {
    // useEventListener always calls the latest handler, so `open` is current.
    useEventListener(undefined, 'keydown', (event: globalThis.KeyboardEvent) => {
        if (manageShortcut && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
            event.preventDefault();
            onOpenChange?.(!open);
        }
    });

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="ds-modal top-[20%] translate-y-0 gap-0 overflow-hidden p-0 font-ui text-(--ds-text) sm:max-w-lg" showCloseButton={false}>
                <DialogTitle className="sr-only">{trans('Search')}</DialogTitle>
                <DialogDescription className="sr-only">{' ' + trans('Jump to a page or switch workspace.') + ' '}</DialogDescription>
                {/* The content mounts on each open, so the query starts empty like the Vue watch(open) reset. */}
                <Palette close={() => onOpenChange?.(false)} />
            </DialogContent>
        </Dialog>
    );
}

function Palette({ close }: { close: () => void }) {
    const page = usePage<SharedProps & { workspace?: Workspace }>();
    const { switchTo } = useWorkspaceSwitch();
    const upgrade = useUpgradeLink();
    const nav = useWorkspaceNav();

    const [query, setQuery] = useState('');
    const [activeIndex, setActiveIndex] = useState(0);
    const [found, setFound] = useState<Record<string, Found[]>>({});
    const searchTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const searchSeq = useRef(0);

    useEffect(() => () => clearTimeout(searchTimer.current), []);

    function visit(url: string): void {
        close();
        router.visit(url);
    }

    function openExternal(url: string): void {
        close();
        window.open(url, '_blank', 'noopener');
    }

    const pages = ((): Command[] => {
        const slug = page.props.workspace?.slug;

        if (!slug) {
            return [];
        }

        const entries: Command[] = [];
        const seen = new Set<string>();
        const add = (label: string, url: string, icon: FilledIconName | IconComponent | undefined, external = false): void => {
            if (seen.has(url)) {
                return;
            }

            seen.add(url);
            entries.push({
                id: `page:${label}`,
                group: 'Pages',
                label,
                filledIcon: typeof icon === 'string' ? icon : undefined,
                icon: typeof icon === 'string' ? undefined : icon,
                run: () => (external ? openExternal(url) : visit(url)),
            });
        };

        for (const item of nav) {
            add(item.label, item.href, item.icon as FilledIconName | IconComponent, item.external);

            for (const child of item.children ?? []) {
                add(child.label, child.href, item.icon as FilledIconName | IconComponent);
            }
        }

        if (upgrade) {
            add(upgrade.label, upgrade.href, CreditCard);
        }

        add(trans('Profile'), onWorkspace(settingsRoutes.profile(slug)).url, User);

        return entries;
    })();

    const workspaces = ((): Command[] => {
        const current = page.props.workspace;

        const items: Command[] = page.props.workspaces.map((workspace) => ({
            id: `workspace:${workspace.id}`,
            group: 'Workspaces' as const,
            label: workspace.name,
            hint: workspaceAddress(workspace.url),
            workspace,
            run: () => {
                close();

                if (current && workspace.id === current.id) {
                    router.visit(onWorkspace(home(current.slug)).url);
                } else if (current) {
                    switchTo(workspace);
                } else {
                    window.location.assign(workspace.switchUrl);
                }
            },
        }));

        items.push({
            id: 'workspace:all',
            group: 'Workspaces',
            label: trans('All workspaces'),
            icon: LayoutGrid,
            run: () => {
                close();
                window.location.assign(new URL(workspacesIndex.url(), page.props.appUrl).href);
            },
        });

        return items;
    })();

    // Vue's watch(query): reset the highlight, then search after a short pause.
    function changeQuery(value: string): void {
        setQuery(value);
        setActiveIndex(0);
        clearTimeout(searchTimer.current);
        // Answers for an earlier query are dropped, and its results go.
        const seq = ++searchSeq.current;
        setFound({});
        const needle = value.trim();
        if (needle.length < 2 || !page.props.workspace) return;
        const slug = page.props.workspace.slug;
        searchTimer.current = setTimeout(async () => {
            try {
                const response = await fetch(onWorkspace(search(slug, { query: { q: needle } })).url, {
                    headers: { Accept: 'application/json' },
                    credentials: 'same-origin',
                });
                if (!response.ok || seq !== searchSeq.current) return;
                const body = await response.json();
                if (seq === searchSeq.current) setFound(body);
            } catch {}
        }, 150);
    }

    const foundCommands = ((): Command[] => {
        const icons: Record<string, IconComponent> = {
            machines: Server,
            services: Layers,
            monitors: Activity,
            workflows: Workflow,
        };
        const groups: Record<string, Group> = {
            machines: 'Machines',
            services: 'Services',
            monitors: 'Monitors',
            workflows: 'Workflows',
        };

        return Object.entries(found).flatMap(([kind, items]) =>
            (items ?? []).map((item, i) => ({
                id: `${kind}:${i}:${item.url}`,
                group: groups[kind] ?? 'Pages',
                label: item.label,
                hint: item.hint ?? undefined,
                icon: icons[kind],
                run: () => visit(item.url),
            })),
        );
    })();

    const actions = ((): Command[] => {
        if (!page.props.workspace) return [];
        const slug = page.props.workspace.slug;
        const needle = query.trim();
        const list: Command[] = [];
        if (needle.length >= 2) {
            list.push({
                id: 'action:logs',
                group: 'Actions',
                label: trans('Search logs for “:needle”', {
                    needle: String(needle),
                }),
                icon: ScrollText,
                run: () => visit(onWorkspace(logsRoutes.index(slug, { query: { q: needle } })).url),
            });
        }
        list.push(
            {
                id: 'action:monitor',
                group: 'Actions',
                label: trans('New monitor'),
                icon: Plus,
                run: () => visit(onWorkspace(monitorsRoutes.index(slug, { query: { new: 1 } })).url),
            },
            {
                id: 'action:workflow',
                group: 'Actions',
                label: trans('New workflow'),
                icon: Plus,
                run: () => visit(onWorkspace(workflowsRoutes.index(slug, { query: { new: 1 } })).url),
            },
        );

        return list;
    })();

    const results = (() => {
        const needle = query.trim().toLowerCase();
        const matches = (command: Command) => needle === '' || command.label.toLowerCase().includes(needle) || (command.hint?.toLowerCase().includes(needle) ?? false);

        const all = [...foundCommands, ...actions.filter((c) => c.id === 'action:logs' || matches(c)), ...pages.filter(matches), ...workspaces.filter(matches)];

        return GROUPS.flatMap((group) => all.filter((c) => c.group === group));
    })();

    const grouped = GROUPS.map((group) => ({
        group,
        items: results.map((command, index) => ({ command, index })).filter(({ command }) => command.group === group),
    })).filter(({ items }) => items.length > 0);

    function scrollActiveIntoView(index: number): void {
        requestAnimationFrame(() => document.getElementById(`command-${index}`)?.scrollIntoView({ block: 'nearest' }));
    }

    function onInputKeydown(event: KeyboardEvent<HTMLInputElement>): void {
        const count = results.length;

        if (event.key === 'ArrowDown' && count > 0) {
            event.preventDefault();
            const next = (activeIndex + 1) % count;
            setActiveIndex(next);
            scrollActiveIntoView(next);
        } else if (event.key === 'ArrowUp' && count > 0) {
            event.preventDefault();
            const next = (activeIndex - 1 + count) % count;
            setActiveIndex(next);
            scrollActiveIntoView(next);
        } else if (event.key === 'Enter') {
            event.preventDefault();
            results[activeIndex]?.run();
        }
    }

    return (
        <>
            <label className="flex h-12 items-center gap-2.5 border-b border-(--ds-border) px-4">
                <Search className="size-4 shrink-0 text-(--ds-text-muted)" strokeWidth={1.5} />
                <span className="sr-only">{trans('Search pages and workspaces')}</span>
                <input
                    value={query}
                    onChange={(e) => changeQuery(e.target.value)}
                    autoFocus
                    type="text"
                    role="combobox"
                    aria-expanded="true"
                    aria-controls={listId}
                    aria-activedescendant={results.length ? `command-${activeIndex}` : undefined}
                    autoComplete="off"
                    spellCheck="false"
                    placeholder={trans('Search pages and workspaces…')}
                    className="h-full min-w-0 grow bg-transparent text-sm text-(--ds-text) outline-none placeholder:text-(--ds-text-faint)"
                    onKeyDown={onInputKeydown}
                />
                <kbd className="rounded-[5px] border border-(--ds-border-hover) px-1.25 py-px text-[11px]/3.5 text-(--ds-text-muted)" aria-hidden="true">
                    Esc
                </kbd>
            </label>

            <div id={listId} role="listbox" aria-label={trans('Results')} className="max-h-80 overflow-y-auto p-1.5">
                {results.length === 0 ? <p className="px-3 py-8 text-center text-[13px]/5 text-(--ds-text-muted)">{' ' + trans('Nothing matches “:query”.', { query }) + ' '}</p> : null}

                {grouped.map((section) => (
                    <div key={section.group}>
                        <p className="px-2.5 pt-2 pb-1.5 text-xs/4 font-medium text-(--ds-text-muted)" aria-hidden="true">
                            {trans(section.group)}
                        </p>
                        {section.items.map(({ command, index }) => {
                            const Icon = command.icon;
                            return (
                                <div
                                    id={`command-${index}`}
                                    key={command.id}
                                    role="option"
                                    aria-selected={index === activeIndex}
                                    className={cn(
                                        'flex h-9 cursor-pointer items-center gap-2.5 rounded-[7px] px-2.5 text-[13px]/4',
                                        index === activeIndex ? 'bg-(--ds-hover) text-(--ds-text)' : 'text-(--ds-text-secondary)',
                                    )}
                                    onMouseMove={() => setActiveIndex(index)}
                                    onClick={() => command.run()}
                                >
                                    {command.workspace ? (
                                        <span
                                            className={cn(
                                                'flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-[4px] text-[10px]/none font-semibold',
                                                workspaceTileColor(command.workspace.id),
                                            )}
                                            aria-hidden="true"
                                        >
                                            {command.workspace.logoUrl ? (
                                                // eslint-disable-next-line @next/next/no-img-element
                                                <img src={command.workspace.logoUrl} alt="" className="size-full object-cover" />
                                            ) : (
                                                workspaceInitial(command.workspace.name)
                                            )}
                                        </span>
                                    ) : command.filledIcon ? (
                                        <FilledIcon name={command.filledIcon} className="text-(--ds-text-muted)" />
                                    ) : Icon ? (
                                        <Icon className="size-4 shrink-0 text-(--ds-text-muted)" strokeWidth={1.5} />
                                    ) : null}
                                    <span className="truncate">{command.label}</span>
                                    {command.hint ? <span className="truncate text-xs text-(--ds-text-muted)">{command.hint}</span> : null}
                                    {index === activeIndex ? <CornerDownLeft className="ml-auto size-3.5 shrink-0 text-(--ds-text-muted)" strokeWidth={1.5} /> : null}
                                </div>
                            );
                        })}
                    </div>
                ))}
            </div>
        </>
    );
}
