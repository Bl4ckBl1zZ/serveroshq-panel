/** resources/js/components/agents/RepoPicker.vue */
import { ArrowRight, Check, Lock, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/components/ui/popover';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import githubRoutes from '@/ui/routes/workspace/github';
import GitHubMark from './GitHubMark';

export type Repository = {
    name: string;
    url: string;
    private: boolean;
    branch: string;
};

const row =
    'flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-[8px] px-2.5 text-left text-[13px]/4 transition-colors hover:bg-(--ds-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)';

/** owner/name from what was typed or pasted, or null. */
function parse(value: string): string | null {
    const text = value.trim();
    const url = text.match(/github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/#?].*)?$/i);
    if (url) return `${url[1]}/${url[2]}`;
    const plain = text.match(/^([\w.-]+)\/([\w.-]+)$/);

    return plain ? `${plain[1]}/${plain[2]}` : null;
}

/** `trigger` is the Vue #trigger slot: one element, used as the popover's trigger. */
export default function RepoPicker({ repo, onPick, trigger }: { repo: string; onPick?: (repo: string, defaultBranch: string | null) => void; trigger: ReactNode }) {
    const page = usePage<{ githubApp: boolean; workspace: { slug: string } }>();
    const connectHref = onWorkspace(githubRoutes.connect(page.props.workspace.slug)).url;

    const [open, setOpen] = useState(false);
    const [search, setSearch] = useState('');
    const input = useRef<HTMLInputElement>(null);

    const [github, setGithub] = useState<{ connected: boolean; repositories: Repository[] } | null>(null);
    const [loading, setLoading] = useState(false);
    const busy = useRef({ loading: false, loaded: false });

    const loadRef = useRef<() => Promise<void>>(async () => {});
    useEffect(() => {
        loadRef.current = async () => {
            if (busy.current.loaded || busy.current.loading || !page.props.githubApp) return;
            busy.current.loading = true;
            setLoading(true);
            try {
                const response = await fetch(onWorkspace(githubRoutes.repositories(page.props.workspace.slug)).url, {
                    credentials: 'same-origin',
                    headers: { Accept: 'application/json' },
                });
                if (response.ok) {
                    busy.current.loaded = true;
                    setGithub((await response.json()) as { connected: boolean; repositories: Repository[] });
                }
            } catch {
                // Typed repositories still work.
            } finally {
                busy.current.loading = false;
                setLoading(false);
            }
        };
    });

    useEffect(() => {
        const timer = setTimeout(() => void loadRef.current());
        return () => clearTimeout(timer);
    }, []);

    function onOpenChange(isOpen: boolean): void {
        setOpen(isOpen);
        if (!isOpen) return;
        setSearch('');
        void loadRef.current();
    }

    const q = search.trim().toLowerCase();
    const list = github?.repositories ?? [];
    const matches = (q ? list.filter((r) => r.name.toLowerCase().includes(q)) : list).slice(0, 50);

    const parsed = parse(search);
    const typed = parsed && !matches.some((r) => r.name.toLowerCase() === parsed.toLowerCase()) ? parsed : null;

    function choose(name: string, branch: string | null): void {
        onPick?.(name, branch);
        setOpen(false);
    }

    function onEnter(): void {
        if (typed) choose(typed, null);
        else if (matches[0]) choose(matches[0].name, matches[0].branch || null);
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
                className="workspace-panel ds-modal z-50 flex max-h-[min(30rem,var(--reka-popover-content-available-height))] w-[min(25rem,calc(100vw-1.5rem))] flex-col overflow-hidden font-ui text-(--ds-text) data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
            >
                <label className="m-2 flex h-9 shrink-0 items-center gap-2 rounded-[9px] border border-(--ds-border-strong) bg-(--ds-field) px-2.5">
                    <Search className="size-3.5 shrink-0 text-(--ds-text-muted)" strokeWidth={1.6} />
                    <span className="sr-only">{trans('Repository')}</span>
                    <input
                        ref={input}
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        className="min-w-0 grow bg-transparent text-[13px]/4 outline-none placeholder:text-(--ds-text-faint)"
                        placeholder={github?.connected ? trans('Search your repositories, or paste a link') : trans('owner/repo, or a GitHub link')}
                        spellCheck={false}
                        autoComplete="off"
                        onKeyDown={(e) => {
                            if (e.key !== 'Enter') return;
                            e.preventDefault();
                            onEnter();
                        }}
                    />
                </label>

                <div className="min-h-0 flex-1 overflow-y-auto border-t border-(--ds-divider) p-1.5">
                    {typed ? (
                        <button type="button" className={row} onClick={() => choose(typed, null)}>
                            <ArrowRight className="size-3.5 shrink-0 text-(--ds-text-muted)" strokeWidth={2} />
                            <span className="text-(--ds-text-muted)">{trans('Use')}</span>
                            <span className="truncate font-ui-mono text-[12.5px]">{typed}</span>
                        </button>
                    ) : null}

                    {loading ? (
                        [1, 2, 3, 4].map((i) => <div key={i} className="mx-2.5 my-2.5 h-4 animate-pulse rounded bg-(--ds-subtle)" style={{ width: `${50 + ((i * 17) % 40)}%` }} />)
                    ) : github?.connected ? (
                        <>
                            <p className="px-2.5 pt-1.5 pb-1 text-[11.5px]/4 text-(--ds-text-faint)">{trans('Your repositories')}</p>
                            {matches.map((r) => (
                                <button key={r.name} type="button" className={row} onClick={() => choose(r.name, r.branch || null)}>
                                    <GitHubMark className="size-3.5 shrink-0 text-(--ds-text-muted)" />
                                    <span className="truncate font-ui-mono text-[12.5px]">{r.name}</span>
                                    {r.private ? <Lock className="size-3 shrink-0 text-(--ds-text-faint)" strokeWidth={2} aria-label={trans('Private')} /> : null}
                                    <span className="ml-auto shrink-0 font-ui-mono text-[11px] text-(--ds-text-faint)">{r.branch}</span>
                                    {repo.toLowerCase() === r.name.toLowerCase() ? <Check className="size-3.5 shrink-0" /> : null}
                                </button>
                            ))}
                            {!matches.length && !typed ? (
                                <p className="px-2.5 py-4 text-center text-[13px]/5 text-(--ds-text-muted)">
                                    {github.repositories.length ? trans('No repository matches.') : trans('GitHub hasn’t shared any repositories with ServerOS yet.')}
                                </p>
                            ) : null}
                        </>
                    ) : page.props.githubApp ? (
                        <a href={connectHref} className="m-1 flex items-center gap-3 rounded-[10px] border border-(--ds-border) p-3 text-left transition-colors hover:bg-(--ds-hover)">
                            <GitHubMark className="size-5 shrink-0" />
                            <span className="flex flex-col">
                                <span className="text-[13px]/5 font-medium">{trans('Connect GitHub')}</span>
                                <span className="text-[12px]/4 text-(--ds-text-muted)">{trans('Pick from your repositories, private ones too.')}</span>
                            </span>
                            <ArrowRight className="ml-auto size-3.5 text-(--ds-text-muted)" strokeWidth={2} />
                        </a>
                    ) : !typed ? (
                        <p className="px-2.5 py-3 text-[12.5px]/5 text-(--ds-text-muted)">
                            {trans('Type owner/repo or paste a GitHub link. Public repositories work as they are; private ones need a GH_TOKEN on the agent’s container.')}
                        </p>
                    ) : null}
                </div>

                {repo ? (
                    <button
                        type="button"
                        className="flex h-9 shrink-0 cursor-pointer items-center gap-2 border-t border-(--ds-divider) px-4 text-[12.5px]/4 text-(--ds-text-muted) hover:bg-(--ds-hover) hover:text-(--ds-text)"
                        onClick={() => choose('', null)}
                    >
                        <X className="size-3.5" strokeWidth={2} />
                        {trans('No repository: let it work without code')}
                    </button>
                ) : null}
            </PopoverContent>
        </Popover>
    );
}
