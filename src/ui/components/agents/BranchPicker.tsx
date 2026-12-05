/** resources/js/components/agents/BranchPicker.vue */
import { ArrowRight, Check, GitBranch, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/components/ui/popover';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import githubRoutes from '@/ui/routes/workspace/github';

const row =
    'flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 text-left text-[13px]/4 transition-colors hover:bg-(--ds-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)';

/** `trigger` is the Vue #trigger slot: one element, used as the popover's trigger. */
export default function BranchPicker({ repo, branch, onPick, trigger }: { repo: string; branch: string; onPick?: (branch: string) => void; trigger: ReactNode }) {
    const page = usePage<{ githubApp: boolean; workspace: { slug: string } }>();

    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState('');
    const input = useRef<HTMLInputElement>(null);
    const [branches, setBranches] = useState<{ repo: string; names: string[] } | null>(null);
    const [loading, setLoading] = useState(false);
    const inFlight = useRef<string | null>(null);
    const repoRef = useRef(repo);
    useEffect(() => {
        repoRef.current = repo;
    });

    async function load(): Promise<void> {
        const [owner, name] = repo.split('/');
        if (!page.props.githubApp || !owner || !name) return;
        if (branches?.repo === repo || inFlight.current === repo) return;
        setLoading(true);
        const asked = repo;
        inFlight.current = asked;
        try {
            const response = await fetch(
                onWorkspace(
                    githubRoutes.branches({
                        workspace: page.props.workspace.slug,
                        owner,
                        repo: name,
                    }),
                ).url,
                {
                    credentials: 'same-origin',
                    headers: { Accept: 'application/json' },
                },
            );
            const names = response.ok ? ((await response.json()) as { branches?: unknown }).branches : null;
            // An answer for a repository that's no longer chosen is dropped.
            if (Array.isArray(names) && asked === repoRef.current) {
                setBranches({ repo: asked, names: names as string[] });
            }
        } catch {
            // Typed branches still work.
        } finally {
            if (inFlight.current === asked) {
                inFlight.current = null;
                setLoading(false);
            }
        }
    }

    function onOpenChange(isOpen: boolean): void {
        setOpen(isOpen);
        if (!isOpen) return;
        setSearch('');
        void load();
    }

    const list = branches?.repo === repo ? branches.names : [];
    const q = search.trim().toLowerCase();
    const names = (q ? list.filter((n) => n.toLowerCase().includes(q)) : list).slice(0, 60);

    const value = search.trim();
    const typed = /^[\w./-]+$/.test(value) && !names.includes(value) ? value : null;

    function choose(name: string): void {
        onPick?.(name);
        setOpen(false);
    }

    return (
        <Popover open={open} onOpenChange={onOpenChange}>
            <PopoverTrigger asChild>{trigger}</PopoverTrigger>
            <PopoverContent
                side="top"
                align="start"
                sideOffset={8}
                collisionPadding={12}
                onOpenAutoFocus={(e) => {
                    e.preventDefault();
                    input.current?.focus();
                }}
                className="workspace-panel ds-modal z-50 flex max-h-[min(24rem,var(--reka-popover-content-available-height))] w-[min(18rem,calc(100vw-1.5rem))] flex-col overflow-hidden font-ui text-(--ds-text) data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
            >
                <label className="m-2 flex h-9 shrink-0 items-center gap-2 rounded-[9px] border border-(--ds-border-strong) bg-(--ds-field) px-2.5">
                    <Search className="size-3.5 shrink-0 text-(--ds-text-muted)" strokeWidth={1.6} />
                    <span className="sr-only">{trans('Branch')}</span>
                    <input
                        ref={input}
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        className="min-w-0 grow bg-transparent font-ui-mono text-[12.5px]/4 outline-none placeholder:font-ui placeholder:text-(--ds-text-faint)"
                        placeholder={trans('Find or type a branch')}
                        spellCheck={false}
                        autoComplete="off"
                        onKeyDown={(e) => {
                            if (e.key !== 'Enter') return;
                            e.preventDefault();
                            if (typed) choose(typed);
                            else if (names[0]) choose(names[0]);
                        }}
                    />
                </label>
                <div className="min-h-0 flex-1 overflow-y-auto border-t border-(--ds-divider) p-1.5">
                    {typed ? (
                        <button type="button" className={row} onClick={() => choose(typed)}>
                            <ArrowRight className="size-3.5 shrink-0 text-(--ds-text-muted)" strokeWidth={2} />
                            <span className="text-(--ds-text-muted)">{trans('Use')}</span>
                            <span className="truncate font-ui-mono text-[12.5px]">{typed}</span>
                        </button>
                    ) : null}
                    {loading
                        ? [1, 2, 3].map((i) => <div key={i} className="mx-2.5 my-2.5 h-4 w-1/2 animate-pulse rounded bg-(--ds-subtle)" />)
                        : names.map((name) => (
                              <button key={name} type="button" className={row} onClick={() => choose(name)}>
                                  <GitBranch className="size-3.5 shrink-0 text-(--ds-text-muted)" strokeWidth={1.75} />
                                  <span className="truncate font-ui-mono text-[12.5px]">{name}</span>
                                  {name === branch ? <Check className="ml-auto size-3.5 shrink-0" /> : null}
                              </button>
                          ))}
                    {!loading && !names.length && !typed ? <p className="px-2.5 py-3 text-[12.5px]/5 text-(--ds-text-muted)">{trans('Type the branch to start from.')}</p> : null}
                </div>
            </PopoverContent>
        </Popover>
    );
}
