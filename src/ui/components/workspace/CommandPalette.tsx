/** resources/js/components/workspace/CommandPalette.vue */
import { Plus } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ComponentType, KeyboardEvent } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import ReIcon from '@/ui/components/icons/ReIcon';
import type { ReiconName } from '@/ui/components/icons/reicons';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { useSettingsNav } from '@/ui/components/workspace/settingsNav';
import { navReicon, useGroupedNav } from '@/ui/components/workspace/shell/groupedNav';
import { useDashboardDesign } from '@/ui/composables/useDashboardDesign';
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

const GROUPS = ['Machines', 'Services', 'Monitors', 'Workflows', 'Actions', 'Pages', 'Settings', 'Workspaces'] as const;

type Group = (typeof GROUPS)[number];

type IconComponent = ComponentType<{ className?: string; strokeWidth?: number }>;

type Command = {
    id: string;
    group: Group;
    label: string;
    hint?: string;
    icon?: IconComponent;
    filledIcon?: FilledIconName;
    /** The filled Reicon the new dashboard draws instead. */
    reicon?: ReiconName;
    workspace?: WorkspaceSummary;
    run: () => void;
};

type Found = { label: string; hint: string | null; url: string };

const listId = 'command-palette-list';

const kbd =
    'flex h-[18px] min-w-[18px] items-center justify-center rounded-[5px] border-[0.5px] border-edge-control bg-surface-badge px-[5px] font-ui-mono text-[10.5px]/3.5 text-fg-tertiary dark:border-white/12 dark:bg-white/[0.06]';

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
            <DialogContent className="ds-modal top-[18%] translate-y-0 gap-0 overflow-hidden p-0 font-ui text-fg-primary sm:max-w-[600px]" showCloseButton={false}>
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
    const nav = useGroupedNav();
    const settingsNav = useSettingsNav();
    const { isNew } = useDashboardDesign();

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

    // Every page the sidebar has, then every settings page, each with its own icon.
    const pages = ((): Command[] => {
        const slug = page.props.workspace?.slug;

        if (!slug) {
            return [];
        }

        const entries: Command[] = [];
        const seen = new Set<string>();
        const add = (group: Group, key: string, label: string, url: string, icon: FilledIconName | IconComponent | undefined, external = false): void => {
            if (url === '' || seen.has(url)) {
                return;
            }

            seen.add(url);
            entries.push({
                id: `page:${key}:${label}`,
                group,
                label,
                filledIcon: typeof icon === 'string' ? icon : undefined,
                icon: typeof icon === 'string' ? undefined : icon,
                reicon: navReicon(key),
                run: () => (external ? openExternal(url) : visit(url)),
            });
        };

        const { top, groups, more, setup, help } = nav;
        for (const leaf of [...top, ...groups.flatMap((group) => group.items), ...more.filter((entry) => entry.key !== 'settings'), ...(setup ? [setup] : []), ...(help ? [help] : [])]) {
            add('Pages', leaf.key, leaf.label, leaf.href, leaf.icon as FilledIconName | IconComponent, leaf.external);
        }

        if (upgrade) {
            add('Pages', 'workspace/Billing', upgrade.label, upgrade.href, CreditCard);
        }

        for (const group of settingsNav) {
            for (const item of group.items) {
                add('Settings', item.key, item.label, item.href, item.icon as FilledIconName | IconComponent);
            }
        }

        add('Settings', 'workspace/settings/Profile', trans('Profile'), onWorkspace(settingsRoutes.profile(slug)).url, User);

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
            reicon: 'grid',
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
        const reicons: Record<string, ReiconName> = {
            machines: 'server',
            services: 'layers',
            monitors: 'activity',
            workflows: 'hierarchy',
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
                reicon: reicons[kind],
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
                reicon: 'document-text',
                run: () => visit(onWorkspace(logsRoutes.index(slug, { query: { q: needle } })).url),
            });
        }
        list.push(
            {
                id: 'action:monitor',
                group: 'Actions',
                label: trans('New monitor'),
                icon: Plus,
                reicon: 'add-circle',
                run: () => visit(onWorkspace(monitorsRoutes.index(slug, { query: { new: 1 } })).url),
            },
            {
                id: 'action:workflow',
                group: 'Actions',
                label: trans('New workflow'),
                icon: Plus,
                reicon: 'add-circle',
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
            <label className="flex h-[52px] items-center gap-3 border-b-[0.5px] border-edge-row px-4">
                <ReIcon name="search-outline" size={17} className="shrink-0 text-fg-muted" />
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
                    className="h-full min-w-0 grow bg-transparent text-[14.5px] tracking-[-0.01em] text-fg-primary outline-none placeholder:text-fg-faint"
                    onKeyDown={onInputKeydown}
                />
            </label>

            <div id={listId} role="listbox" aria-label={trans('Results')} className="max-h-[min(420px,56vh)] scroll-py-2 overflow-y-auto p-2">
                {results.length === 0 ? <p className="px-3 py-10 text-center text-[13px]/5 text-fg-muted">{' ' + trans('Nothing matches “:query”.', { query }) + ' '}</p> : null}

                {grouped.map((section, sectionIndex) => (
                    <div key={section.group} className={cn(sectionIndex > 0 && 'mt-2')}>
                        <p className="px-2.5 pt-1.5 pb-1 text-[11.5px]/4 font-medium text-fg-muted" aria-hidden="true">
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
                                        'group/cmd flex h-9 cursor-pointer items-center gap-3 rounded-[8px] px-2.5 text-[13.5px]/5 tracking-[-0.005em]',
                                        index === activeIndex ? 'bg-black/[0.055] text-fg-primary dark:bg-white/[0.075]' : 'text-fg-secondary',
                                    )}
                                    onMouseMove={() => setActiveIndex(index)}
                                    onClick={() => command.run()}
                                >
                                    <span className={cn('flex size-4 shrink-0 items-center justify-center', index === activeIndex ? 'text-fg-primary' : 'text-fg-muted')} aria-hidden="true">
                                        {command.workspace ? (
                                            <span className={cn('flex size-4 items-center justify-center overflow-hidden rounded-[4px] text-[9px]/none font-semibold', workspaceTileColor(command.workspace.id))}>
                                                {command.workspace.logoUrl ? (
                                                    // eslint-disable-next-line @next/next/no-img-element
                                                    <img src={command.workspace.logoUrl} alt="" className="size-full object-cover" />
                                                ) : (
                                                    workspaceInitial(command.workspace.name)
                                                )}
                                            </span>
                                        ) : command.reicon && (isNew || !(command.filledIcon || Icon)) ? (
                                            <ReIcon name={command.reicon} size={16} />
                                        ) : command.filledIcon ? (
                                            <FilledIcon name={command.filledIcon} size={16} />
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
                    {trans('Move')}
                </span>
                <span className="flex items-center gap-1.5">
                    <kbd className={kbd}>↵</kbd>
                    {trans('Open')}
                </span>
                <span className="ml-auto flex items-center gap-1.5">
                    <kbd className={kbd}>Esc</kbd>
                    {trans('Close')}
                </span>
            </div>
        </>
    );
}
