/** resources/js/components/deploy/DockerHubImages.vue */
import { useRef, useState } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { DockerHubList, DockerHubPick, DockerHubTag } from '@/ui/components/integrations/dockerHub';
import { bytes } from '@/ui/components/machines/serviceFormat';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import dockerHubRoutes from '@/ui/routes/workspace/docker-hub';
import { shortAgo } from './catalog';

function tagDetails(tag: DockerHubTag): string {
    return [
        shortAgo(tag.pushedAt) ? trans('pushed :when', { when: shortAgo(tag.pushedAt) ?? '' }) : null,
        tag.size ? bytes(tag.size) : null,
        tag.platforms.length ? tag.platforms.join(', ') : null,
    ]
        .filter(Boolean)
        .join(' · ');
}

export default function DockerHubImages({
    list,
    connectUrl,
    disabled = false,
    onChoose,
}: {
    list: DockerHubList | null;
    connectUrl: string;
    disabled?: boolean;
    onChoose?: (pick: DockerHubPick) => void;
}) {
    const page = usePage<{ workspace: { slug: string } }>();

    const [query, setQuery] = useState('');
    const [open, setOpen] = useState<string | null>(null);
    const [tags, setTags] = useState<Record<string, DockerHubTag[] | string>>({});
    const loading = useRef(new Set<string>());

    const matches = (() => {
        const term = query.trim().toLowerCase();

        return (list?.repositories ?? []).filter((row) => row.repository.includes(term)).slice(0, 8);
    })();

    async function toggle(repository: string): Promise<void> {
        const next = open === repository ? null : repository;
        setOpen(next);
        if (next === null || Array.isArray(tags[repository]) || loading.current.has(repository)) return;

        const set = (value: DockerHubTag[] | string) => setTags((current) => ({ ...current, [repository]: value }));
        loading.current.add(repository);
        setTags((current) => {
            const rest = { ...current };
            delete rest[repository];

            return rest;
        });
        try {
            const response = await fetch(
                onWorkspace(
                    dockerHubRoutes.tags(page.props.workspace.slug, {
                        query: { repository },
                    }),
                ).url,
                {
                    credentials: 'same-origin',
                    headers: { Accept: 'application/json' },
                },
            );
            const body = (await response.json().catch(() => ({}))) as {
                tags?: DockerHubTag[];
                error?: string;
            };
            set(response.ok ? (body.error && !body.tags?.length ? body.error : (body.tags ?? [])) : trans('Couldn’t load its tags. Try again.'));
        } catch {
            set(trans('Couldn’t load its tags. Try again.'));
        } finally {
            loading.current.delete(repository);
        }
    }

    return (
        <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
                {list?.connected ? (
                    <>
                        <span className="flex h-7 items-center gap-1.5 rounded-[6px] px-1 text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">
                            <BrandLogo name="docker" size={14} />
                            {list.account?.username}
                        </span>
                        <span className="min-w-2 flex-1" />
                        <label className="flex h-7 w-[236px] max-w-full items-center gap-[7px] rounded-[6px] border-[0.5px] border-[#dcdcdc] bg-[#f5f5f5] px-[9px] shadow-[inset_0_1px_2px_rgb(0_0_0/0.06)] focus-within:border-[#4a4a4a] dark:border-[#2a2a2a] dark:bg-[#101010] dark:shadow-[inset_0_1px_2px_rgb(0_0_0/0.5)]">
                            <FilledIcon name="search-fill" size={13} className="shrink-0 text-fg-muted" />
                            <span className="sr-only">{trans('Search images')}</span>
                            <input
                                value={query}
                                onChange={(e) => setQuery(e.target.value)}
                                type="text"
                                autoComplete="off"
                                spellCheck="false"
                                placeholder={trans('Search images')}
                                className="h-full min-w-0 flex-1 bg-transparent text-[12.5px]/4 tracking-[-0.005em] text-fg-primary outline-none placeholder:text-fg-faint"
                            />
                        </label>
                    </>
                ) : list ? (
                    <>
                        <a href={connectUrl} className="dash-button dash-button--secondary dash-button--sm">
                            <BrandLogo name="docker" size={14} />
                            {trans('Connect Docker Hub')}
                        </a>
                        <span className="text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">{trans('to deploy your images, private ones too')}</span>
                    </>
                ) : null}
            </div>

            {list === null ? (
                <div className="h-[81px] animate-pulse rounded-[8px] bg-[#f2f2f2] dark:bg-[#1c1c1c]" aria-label={trans('Loading your images')} />
            ) : list.connected ? (
                <ul className="overflow-clip rounded-[8px] border-[0.5px] border-[#e2e2e2] bg-white shadow-[0_1px_2px_rgb(0_0_0/0.06)] dark:border-[#2a2a2a] dark:bg-[#1c1c1c] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.04),0_3px_6px_-2px_rgb(0_0_0/0.3),0_1px_1.5px_rgb(0_0_0/0.5)]">
                    {matches.map((row) => {
                        const rowTags = tags[row.repository];

                        return (
                            <li key={row.repository} className="border-b-[0.5px] border-[#ececec] last:border-b-0 dark:border-[#262626]">
                                <button
                                    type="button"
                                    className="flex h-10 w-full cursor-pointer items-center gap-2.5 pr-3 pl-2 text-left hover:bg-black/[0.02] focus-visible:outline-2 focus-visible:outline-(--ds-ring) dark:hover:bg-white/[0.02]"
                                    aria-expanded={open === row.repository}
                                    onClick={() => void toggle(row.repository)}
                                >
                                    <span className="flex size-[26px] shrink-0 items-center justify-center rounded-[6px] bg-[#f2f2f2] shadow-[0_1px_1.5px_rgb(0_0_0/0.08)] dark:bg-[#262626] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.05),0_1px_1.5px_rgb(0_0_0/0.5)]">
                                        <BrandLogo name="docker" size={15} />
                                    </span>
                                    <span className="flex min-w-0 items-center text-[13px]/5">
                                        <span className="truncate tracking-[-0.005em] text-fg-muted">{row.namespace}/</span>
                                        <span className="truncate font-medium tracking-[-0.01em] text-fg-primary">{row.name}</span>
                                        {row.private ? (
                                            <FilledIcon name="lock-fill" size={12} className="ml-1.5 shrink-0 text-fg-muted" aria-label={trans('Private')} />
                                        ) : null}
                                    </span>
                                    <span className="flex-1" />
                                    <span className="hidden shrink-0 text-[12px]/4 tracking-[-0.005em] text-fg-tertiary min-[560px]:block">{shortAgo(row.pushedAt)}</span>
                                    <FilledIcon name={open === row.repository ? 'chevron-up' : 'chevron-down'} size={13} className="shrink-0 text-fg-muted" />
                                </button>
                                {open === row.repository ? (
                                    <div className="border-t-[0.5px] border-[#ececec] bg-[#fafafa] dark:border-[#262626] dark:bg-[#181818]">
                                        {rowTags === undefined ? (
                                            <p className="px-3 py-2.5 text-[12.5px]/4 text-fg-muted" role="status">
                                                {trans('Loading tags…')}
                                            </p>
                                        ) : typeof rowTags === 'string' ? (
                                            <p className="px-3 py-2.5 text-[12.5px]/4 text-status-down" role="alert">
                                                {rowTags}
                                            </p>
                                        ) : !rowTags?.length ? (
                                            <p className="px-3 py-2.5 text-[12.5px]/4 text-fg-muted">{trans('Nothing has been pushed here yet.')}</p>
                                        ) : (
                                            <ul className="flex flex-col">
                                                {rowTags.map((tag) => (
                                                    <li
                                                        key={tag.name}
                                                        className="flex h-10 items-center gap-2.5 border-t-[0.5px] border-[#ececec] pr-1.5 pl-[46px] first:border-t-0 dark:border-[#232323]"
                                                    >
                                                        <span className="min-w-0 truncate font-ui-mono text-[12.5px]/5 text-fg-primary">{tag.name}</span>
                                                        <span className="hidden min-w-0 truncate text-[12px]/4 tracking-[-0.005em] text-fg-tertiary min-[560px]:block">
                                                            {tagDetails(tag)}
                                                        </span>
                                                        <span className="flex-1" />
                                                        <button
                                                            type="button"
                                                            className="dash-button dash-button--secondary dash-button--sm"
                                                            disabled={disabled}
                                                            onClick={() =>
                                                                onChoose?.({
                                                                    repository: row.repository,
                                                                    tag,
                                                                })
                                                            }
                                                        >
                                                            {trans('Deploy')}
                                                        </button>
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                    </div>
                                ) : null}
                            </li>
                        );
                    })}
                    {matches.length === 0 ? (
                        <li className="flex h-10 items-center px-3 text-[12.5px]/4 text-fg-muted">
                            {query.trim()
                                ? trans('No image matches “:query”.', {
                                      query: query.trim(),
                                  })
                                : trans('No repositories on this Docker Hub account yet.')}
                        </li>
                    ) : null}
                    {list.error ? (
                        <li
                            className="flex min-h-10 items-center border-t-[0.5px] border-[#ececec] px-3 py-2 text-[12.5px]/4 text-status-down dark:border-[#262626]"
                            role="alert"
                        >
                            {trans('Couldn’t load every repository: :error', {
                                error: list.error,
                            })}
                        </li>
                    ) : null}
                </ul>
            ) : null}
        </div>
    );
}
