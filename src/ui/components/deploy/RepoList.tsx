/** resources/js/components/deploy/RepoList.vue */
import { Check } from 'lucide-react';
import { useState } from 'react';
import BootLoader from '@/ui/components/dash/BootLoader';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { trans } from '@/ui/lib/i18n';
import { languageIcon, looksLikeRepository, shortAgo } from './catalog';
import PickerButton from './PickerButton';
import TemplateLogo from './TemplateLogo';

export type Repository = {
    name: string;
    url: string;
    private: boolean;
    branch: string;
    pushed?: string;
    language?: string | null;
    provider?: 'github' | 'gitlab';
    visibility?: 'public' | 'internal' | 'private';
    account?: number;
};

export type GitHubAccount = {
    login: string;
    type: string | null;
    connectedBy: string | null;
};

export type GitHubRepositories = {
    connected: boolean;
    accounts?: GitHubAccount[];
    repositories: Repository[];
};

export type GitLabAccount = {
    id: number;
    login: string;
    label: string;
    host: string;
    connectedBy: string | null;
    error: string | null;
};

export type GitLabRepositories = {
    connected: boolean;
    accounts: GitLabAccount[];
    repositories: Repository[];
};

type Source = {
    key: string;
    provider: 'github' | 'gitlab';
    label: string;
    connectedBy: string | null;
    has: (repository: Repository) => boolean;
};

function owner(name: string): string {
    return name.includes('/') ? `${name.slice(0, name.lastIndexOf('/'))}/` : '';
}

function repo(name: string): string {
    return name.includes('/') ? name.slice(name.lastIndexOf('/') + 1) : name;
}

function details(repository: Repository): string {
    const ago = shortAgo(repository.pushed) ?? '';
    if (repository.provider !== 'gitlab') {
        return ago;
    }

    return [repository.visibility === 'internal' ? trans('Internal') : null, repository.branch || null, ago || null].filter(Boolean).join(' · ');
}

export default function RepoList({
    github,
    gitlab = undefined,
    available,
    connectUrl,
    gitlabConnectUrl = null,
    busy = null,
    disabled = false,
    searchless = false,
    query: queryProp,
    onQueryChange,
    onImport,
}: {
    github: GitHubRepositories | null;
    gitlab?: GitLabRepositories | null;
    available: boolean;
    connectUrl: string;
    gitlabConnectUrl?: string | null;
    busy?: string | null;
    disabled?: boolean;
    /** The query comes from a field outside the list, so it has none of its own. */
    searchless?: boolean;
    query?: string;
    onQueryChange?: (query: string) => void;
    onImport?: (url: string) => void;
}) {
    const [localQuery, setLocalQuery] = useState('');
    const query = queryProp ?? localQuery;
    const setQuery = (value: string) => {
        if (queryProp === undefined) setLocalQuery(value);
        onQueryChange?.(value);
    };

    const connected = Boolean(github?.connected) || Boolean(gitlab?.connected);

    const sources: Source[] = [
        ...(github?.connected ? (github.accounts ?? []) : []).map(
            (item): Source => ({
                key: `github:${item.login}`,
                provider: 'github',
                label: item.login,
                connectedBy: item.connectedBy,
                has: (repository) => repository.provider !== 'gitlab' && repository.name.toLowerCase().startsWith(`${item.login.toLowerCase()}/`),
            }),
        ),
        ...(gitlab?.accounts ?? []).map(
            (item): Source => ({
                key: `gitlab:${item.id}`,
                provider: 'gitlab',
                label: item.host === 'gitlab.com' ? item.login : `${item.login} · ${item.host}`,
                connectedBy: item.connectedBy,
                has: (repository) => repository.provider === 'gitlab' && repository.account === item.id,
            }),
        ),
    ];
    const [picked, setAccount] = useState<string | null>(null);
    // The Vue watch dropped an account that's no longer in the list; here it reads as none.
    const account = picked && sources.some((a) => a.key === picked) ? picked : null;

    const chosen = sources.find((a) => a.key === account) ?? (sources.length === 1 ? sources[0] : null);

    const accountLabel = chosen?.label ?? null;

    const pickerLogo = chosen?.provider ?? (github?.connected || !gitlab?.connected ? 'github' : 'gitlab');

    const connectedBy = (chosen ?? sources[0])?.connectedBy ?? null;

    const failures = (gitlab?.accounts ?? []).filter((item) => item.error && (account === null || account === `gitlab:${item.id}`));

    const pasted = looksLikeRepository(query);

    const everything: Repository[] = [...(github?.connected ? github.repositories : []), ...(gitlab?.repositories ?? [])].sort((a, b) =>
        (b.pushed ?? '').localeCompare(a.pushed ?? ''),
    );

    const matches = (() => {
        const term = query.trim().toLowerCase();
        if (pasted) return [];
        const only = sources.find((a) => a.key === account);

        return everything
            .filter((repository) => !only || only.has(repository))
            .filter((repository) => repository.name.toLowerCase().includes(term))
            .slice(0, 8);
    })();

    function submit(): void {
        const text = query.trim();
        if (!text || disabled) return;
        if (pasted) {
            onImport?.(text);
        } else if (matches.length === 1) {
            onImport?.(matches[0].url);
        }
    }

    return (
        <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
                {connected ? (
                    <>
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <PickerButton label={accountLabel ?? trans('All accounts')} logo={pickerLogo} strong />
                            </DropdownMenuTrigger>
                            <DropdownMenuContent className="ds-modal min-w-48 font-ui" align="start">
                                {sources.length > 1 ? (
                                    <DropdownMenuItem onSelect={() => setAccount(null)}>
                                        {trans('All accounts')}
                                        {account === null ? <Check className="ml-auto size-3.5" /> : null}
                                    </DropdownMenuItem>
                                ) : null}
                                {sources.map((item) => (
                                    <DropdownMenuItem key={item.key} onSelect={() => setAccount(sources.length > 1 ? item.key : null)}>
                                        <BrandLogo name={item.provider} size={14} />
                                        {item.label}
                                        {chosen?.key === item.key ? <Check className="ml-auto size-3.5" /> : null}
                                    </DropdownMenuItem>
                                ))}
                                <DropdownMenuSeparator />
                                {available ? (
                                    <DropdownMenuItem asChild>
                                        <a href={connectUrl}>{github?.connected ? trans('Connect another account') : trans('Connect GitHub')}</a>
                                    </DropdownMenuItem>
                                ) : null}
                                {gitlabConnectUrl && gitlab !== undefined ? (
                                    <DropdownMenuItem asChild>
                                        <a href={gitlabConnectUrl}>{gitlab?.connected ? trans('Connect another GitLab account') : trans('Connect GitLab')}</a>
                                    </DropdownMenuItem>
                                ) : null}
                            </DropdownMenuContent>
                        </DropdownMenu>
                        <span className="flex min-w-0 items-center gap-1.5 text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">
                            <span className="size-1.5 shrink-0 rounded-full bg-[#3ec46d]" aria-hidden="true" />
                            <span className="truncate">{connectedBy ? trans('Connected by :name', { name: connectedBy }) : trans('Connected')}</span>
                        </span>
                    </>
                ) : available && github ? (
                    <>
                        <a href={connectUrl} className="dash-button dash-button--secondary dash-button--sm">
                            <BrandLogo name="github" size={14} />
                            {trans('Connect GitHub')}
                        </a>
                        <span className="text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">{trans('to pick from your repos, private ones too')}</span>
                    </>
                ) : !available ? (
                    <span className="text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">{trans('Paste a public GitHub link, or a git SSH address.')}</span>
                ) : null}
                <span className="min-w-2 flex-1" />
                {!searchless ? (
                    <label className="flex h-7 w-[236px] max-w-full items-center gap-[7px] rounded-[6px] border-[0.5px] border-[#dcdcdc] bg-[#f5f5f5] px-[9px] shadow-[inset_0_1px_2px_rgb(0_0_0/0.06)] focus-within:border-[#4a4a4a] dark:border-[#2a2a2a] dark:bg-[#101010] dark:shadow-[inset_0_1px_2px_rgb(0_0_0/0.5)]">
                        <FilledIcon name="search-fill" size={13} className="shrink-0 text-fg-muted" />
                        <span className="sr-only">{trans('Search repos, or paste a URL')}</span>
                        <input
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            type="text"
                            autoComplete="off"
                            spellCheck="false"
                            placeholder={connected ? trans('Search repos, or paste a URL') : trans('Paste a repository URL')}
                            className="h-full min-w-0 flex-1 bg-transparent text-[12.5px]/4 tracking-[-0.005em] text-fg-primary outline-none placeholder:text-fg-faint"
                            onKeyDown={(e) => {
                                if (e.key !== 'Enter') return;
                                e.preventDefault();
                                submit();
                            }}
                        />
                    </label>
                ) : null}
            </div>

            {(available && github === null) || gitlab === null ? (
                <div className="flex h-[168px] items-center justify-center rounded-[8px] border-[0.5px] border-[#e2e2e2] bg-white shadow-[0_1px_2px_rgb(0_0_0/0.06)] dark:border-[#2a2a2a] dark:bg-[#1c1c1c] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.04),0_3px_6px_-2px_rgb(0_0_0/0.3),0_1px_1.5px_rgb(0_0_0/0.5)]">
                    <BootLoader size="sm" label={available && github === null ? trans('Fetching from GitHub…') : trans('Fetching from GitLab…')} />
                </div>
            ) : (searchless ? !pasted && connected : pasted || matches.length || connected) ? (
                <ul className="overflow-clip rounded-[8px] border-[0.5px] border-[#e2e2e2] bg-white shadow-[0_1px_2px_rgb(0_0_0/0.06)] dark:border-[#2a2a2a] dark:bg-[#1c1c1c] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.04),0_3px_6px_-2px_rgb(0_0_0/0.3),0_1px_1.5px_rgb(0_0_0/0.5)]">
                    {pasted ? (
                        <li className="flex h-10 items-center gap-2.5 pr-1.5 pl-2">
                            <span className="flex size-[26px] shrink-0 items-center justify-center rounded-[6px] bg-[#f2f2f2] text-fg-secondary shadow-[0_1px_1.5px_rgb(0_0_0/0.08)] dark:bg-[#262626] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.05),0_1px_1.5px_rgb(0_0_0/0.5)]">
                                <FilledIcon name="branch-fill" size={15} />
                            </span>
                            <span className="min-w-0 flex-1 truncate font-ui-mono text-[12px]/5 text-fg-primary">{query.trim()}</span>
                            <button type="button" className="dash-button dash-button--secondary dash-button--sm" disabled={disabled} onClick={submit}>
                                {trans('Import')}
                            </button>
                        </li>
                    ) : null}
                    {(pasted ? [] : matches).map((repository) => (
                        <li
                            key={repository.url}
                            className="flex h-10 items-center gap-2.5 border-b-[0.5px] border-[#ececec] pr-1.5 pl-2 last:border-b-0 dark:border-[#262626]"
                        >
                            <span className="flex size-[26px] shrink-0 items-center justify-center rounded-[6px] bg-[#f2f2f2] shadow-[0_1px_1.5px_rgb(0_0_0/0.08)] dark:bg-[#262626] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.05),0_1px_1.5px_rgb(0_0_0/0.5)]">
                                {repository.provider === 'gitlab' ? (
                                    <BrandLogo name="gitlab" size={15} />
                                ) : (
                                    <TemplateLogo icon={languageIcon(repository.language)} size={15} />
                                )}
                            </span>
                            <span className="flex min-w-0 items-center text-[13px]/5">
                                <span className="truncate tracking-[-0.005em] text-fg-muted">{owner(repository.name)}</span>
                                <span className="truncate font-medium tracking-[-0.01em] text-fg-primary">{repo(repository.name)}</span>
                                {repository.private ? (
                                    <FilledIcon
                                        name="lock-fill"
                                        size={12}
                                        className="ml-1.5 shrink-0 text-fg-muted"
                                        aria-label={repository.visibility === 'internal' ? trans('Internal') : trans('Private')}
                                    />
                                ) : null}
                            </span>
                            <span className="flex-1" />
                            <span className="hidden shrink-0 items-center gap-1.5 text-[12px]/4 tracking-[-0.005em] text-fg-tertiary min-[560px]:flex">
                                {repository.language ? (
                                    <>
                                        {repository.language}
                                        <span className="text-fg-faint" aria-hidden="true">
                                            ·
                                        </span>
                                    </>
                                ) : null}
                                {details(repository)}
                            </span>
                            <button
                                type="button"
                                className="dash-button dash-button--secondary dash-button--sm"
                                disabled={disabled}
                                aria-busy={busy === repository.url || undefined}
                                onClick={() => onImport?.(repository.url)}
                            >
                                {busy === repository.url ? trans('Looking…') : trans('Import')}
                            </button>
                        </li>
                    ))}
                    {!pasted && matches.length === 0 ? (
                        <li className="flex h-10 items-center px-3 text-[12.5px]/4 text-fg-muted">
                            {query.trim()
                                ? trans('No repository matches “:query”.', {
                                      query: query.trim(),
                                  })
                                : github?.connected
                                  ? trans('No repositories are shared with ServerOS yet.')
                                  : trans('No projects to deploy yet.')}
                        </li>
                    ) : null}
                    {(pasted ? [] : failures).map((item) => (
                        <li
                            key={`error-${item.id}`}
                            className="flex min-h-10 items-center border-t-[0.5px] border-[#ececec] px-3 py-2 text-[12.5px]/4 text-status-down dark:border-[#262626]"
                            role="alert"
                        >
                            {trans('Couldn’t load :account’s projects: :error', {
                                account: item.label,
                                error: item.error ?? '',
                            })}
                        </li>
                    ))}
                </ul>
            ) : null}
        </div>
    );
}
