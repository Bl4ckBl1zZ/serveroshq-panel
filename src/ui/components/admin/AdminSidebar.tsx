'use client';

/** resources/js/components/admin/AdminSidebar.vue */
import { ChevronRight } from 'lucide-react';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useAdminNav } from '@/ui/components/admin/adminNav';
import ReIcon from '@/ui/components/icons/ReIcon';
import IconTip from '@/ui/components/workspace/IconTip';
import PaneledNavRow from '@/ui/components/workspace/shell/PaneledNavRow';
import { usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

// The admin's sidebar, drawn like the new dashboard's: every page in sight, grouped under quiet
// headings you can fold away. Folded groups are remembered on this device.

const FOLDED_KEY = 'admin-sidebar-folded';
const NONE: string[] = [];

let folded: string[] | null = null;
const listeners = new Set<() => void>();

function readFolded(): string[] {
    if (folded === null) {
        try {
            const parsed: unknown = JSON.parse(window.localStorage.getItem(FOLDED_KEY) ?? '[]');
            folded = Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : NONE;
        } catch {
            folded = NONE;
        }
    }

    return folded;
}

function saveFolded(value: string[]): void {
    folded = value;
    listeners.forEach((listener) => listener());
    try {
        window.localStorage.setItem(FOLDED_KEY, JSON.stringify(value));
    } catch {
        // Private mode: folded for this visit.
    }
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

export default function AdminSidebar({ className }: { className?: string }) {
    const page = usePage();
    const nav = useAdminNav();
    const list = useRef<HTMLDivElement>(null);
    const closed = useSyncExternalStore(subscribe, readFolded, () => NONE);

    function isOpen(key: string): boolean {
        // The group you're in stays open, so the page you're on is always in the list.
        const current = nav.groups.find((group) => group.key === key)?.items.some((leaf) => leaf.current);

        return current || !closed.includes(key);
    }

    function toggle(key: string): void {
        const others = closed.filter((k) => k !== key);
        saveFolded(isOpen(key) ? [...others, key] : others);
    }

    // Keep the page you're on in view when the list is longer than the window.
    useEffect(() => {
        list.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest' });
    }, [page.component]);

    return (
        <nav className={cn('flex h-full flex-col font-ui text-fg-primary', className)} aria-label="Admin">
            <div ref={list} className="flex min-h-0 grow [scrollbar-width:none] flex-col overflow-x-hidden overflow-y-auto px-3 pt-1 pb-4">
                <div className="flex w-full flex-col gap-px">
                    {nav.top.map((leaf) => (
                        <PaneledNavRow key={leaf.key} leaf={leaf} />
                    ))}
                </div>

                {nav.groups.map((group) => {
                    const open = isOpen(group.key);

                    return (
                        <section key={group.key} className="flex w-full flex-col" aria-label={group.label}>
                            <button
                                type="button"
                                className="group/head mt-4 mb-0.5 flex h-7 w-full shrink-0 cursor-pointer items-center gap-1.5 rounded-[7px] px-2.5 text-left transition-colors hover:bg-surface-ground-hover focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)"
                                aria-expanded={open}
                                onClick={() => toggle(group.key)}
                            >
                                <span className="min-w-0 flex-1 truncate text-[12px]/4 font-medium text-fg-muted transition-colors group-hover/head:text-fg-secondary">{group.label}</span>
                                {!open && group.items.some((leaf) => leaf.badge) ? <span className="size-1.5 rounded-full bg-dash-blue" aria-label="Something new inside" /> : null}
                                <ChevronRight
                                    className={cn('size-3.5 shrink-0 text-fg-muted transition-transform duration-200 ease-out motion-reduce:transition-none', open && 'rotate-90')}
                                    strokeWidth={1.8}
                                    aria-hidden="true"
                                />
                            </button>
                            <div
                                className={cn(
                                    'grid transition-[grid-template-rows] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)] motion-reduce:transition-none',
                                    open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]',
                                )}
                                inert={!open}
                            >
                                <div className="flex min-h-0 flex-col gap-px overflow-hidden">
                                    {group.items.map((leaf) => (
                                        <PaneledNavRow key={leaf.key} leaf={leaf} />
                                    ))}
                                </div>
                            </div>
                        </section>
                    );
                })}
            </div>

            <div className="flex shrink-0 flex-col gap-2 border-t-[0.5px] border-edge-strong/70 px-3 pt-2 pb-2">
                {nav.tools.length ? (
                    <div className="flex items-center gap-0.5 px-1">
                        {nav.tools.map((tool) => {
                            const Icon = tool.icon;

                            return (
                                <IconTip key={tool.key} label={tool.label} side="top">
                                    <a
                                        href={tool.href}
                                        target="_blank"
                                        rel="noopener"
                                        aria-label={`${tool.label}, opens in a new tab`}
                                        className="flex size-8 items-center justify-center rounded-[8px] text-fg-muted transition-colors hover:bg-black/[0.035] hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring) dark:hover:bg-white/[0.045]"
                                    >
                                        {typeof Icon === 'string' ? null : <Icon className="size-4" strokeWidth={1.7} />}
                                    </a>
                                </IconTip>
                            );
                        })}
                    </div>
                ) : null}
                {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- a full load into the workspace, as in the Vue layout */}
                <a
                    href="/dashboard"
                    className="group/row flex h-8 items-center gap-2.5 rounded-[8px] px-2.5 text-fg-secondary transition-colors hover:bg-black/[0.035] hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring) dark:hover:bg-white/[0.045]"
                >
                    <ReIcon name="sidebar-left" size={16} className="shrink-0 text-fg-muted group-hover/row:text-fg-secondary" />
                    <span className="min-w-0 flex-1 truncate text-[13.5px]/5 tracking-[-0.01em]">Back to your workspace</span>
                </a>
            </div>
        </nav>
    );
}
