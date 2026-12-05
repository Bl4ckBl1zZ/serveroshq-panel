/** resources/js/components/code/RepositoryForm.vue */
import { useEffect, useState } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { SelectMenu } from '@/ui/components/ui/select';
import { trans } from '@/ui/lib/i18n';
import { Link, useForm } from '@/ui/lib/inertia';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import codeRoutes from '@/ui/routes/workspace/code';
import githubRoutes from '@/ui/routes/workspace/github';

export type CodeRepository = {
    repo: string;
    branch: string;
    folder: string;
    private: boolean;
    url: string;
    pullRequest: { number: number; url: string } | null;
};

type Listed = { name: string; private: boolean; branch: string };

const field = 'flex h-[34px] items-center gap-2 rounded-[7px] border-[0.5px] border-edge-row bg-surface-field px-2.5 shadow-[inset_0_1px_2px_rgb(0_0_0/0.4)]';
const label = 'text-[12px]/4 font-medium text-fg-tertiary';

export default function RepositoryForm({
    slug,
    repository,
    defaults,
    canManage,
    connected,
}: {
    slug: string;
    repository: CodeRepository | null;
    defaults: { branch: string; folder: string };
    canManage: boolean;
    connected: boolean;
}) {
    const [fetched, setFetched] = useState<{ slug: string; repos: Listed[] } | null>(null);
    const listed = fetched?.slug === slug ? fetched.repos : null;
    const form = useForm({
        repo: repository?.repo ?? '',
        branch: repository?.branch ?? defaults.branch,
        folder: repository ? repository.folder : defaults.folder,
    });

    const editable = connected && canManage;
    const options = (listed ?? []).map((repo) => ({
        value: repo.name,
        label: repo.name,
        hint: repo.private ? trans('Private') : undefined,
    }));
    if (repository && !options.some((option) => option.value === repository.repo)) {
        options.unshift({ value: repository.repo, label: repository.repo, hint: undefined });
    }
    const placeholder = listed === null ? trans('Loading repositories…') : options.length ? trans('Pick a repository') : trans('No repositories shared with ServerOS');
    const dirty = form.data.repo !== (repository?.repo ?? '') || form.data.branch !== (repository?.branch ?? defaults.branch) || form.data.folder !== (repository ? repository.folder : defaults.folder);
    const folderLabel = repository?.folder ? `${repository.folder}/` : trans('The repository root');

    useEffect(() => {
        if (!editable) return;
        let stopped = false;
        void (async () => {
            try {
                const response = await fetch(onWorkspace(githubRoutes.repositories(slug)).url, {
                    credentials: 'same-origin',
                    headers: { Accept: 'application/json' },
                });
                const body = response.ok ? ((await response.json()) as { repositories?: Listed[] }) : null;
                if (!stopped) setFetched({ slug, repos: body?.repositories ?? [] });
            } catch {
                if (!stopped) setFetched({ slug, repos: [] });
            }
        })();
        return () => {
            stopped = true;
        };
    }, [editable, slug]);

    function save(): void {
        form.put(onWorkspace(codeRoutes.repository(slug)).url, {
            preserveScroll: true,
            onSuccess: () => form.setDefaults(),
        });
    }

    return (
        <>
            {editable ? (
                <>
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="code-repo" className={label}>
                            {trans('Repository')}
                        </label>
                        <div className="relative">
                            <BrandLogo name="github" size={14} className="pointer-events-none absolute top-[10px] left-2.5 z-10" />
                            <SelectMenu
                                id="code-repo"
                                value={form.data.repo}
                                onValueChange={(value: string) => form.setData('repo', value)}
                                options={options}
                                placeholder={placeholder}
                                disabled={listed === null}
                                className="h-[34px] w-full rounded-[7px] border-[0.5px] border-edge-row bg-surface-field pr-2.5 pl-8 text-[13px]/5 text-fg-primary shadow-[inset_0_1px_2px_rgb(0_0_0/0.4)] transition-colors hover:border-edge-strong"
                            />
                        </div>
                        {form.errors.repo ? <p className="text-[12px]/4 text-status-down">{form.errors.repo}</p> : null}
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="code-branch" className={label}>
                            {trans('Branch')}
                        </label>
                        <div className={field}>
                            <FilledIcon name="branch-fill" size={14} className="text-fg-muted" />
                            <input
                                id="code-branch"
                                value={form.data.branch}
                                onChange={(e) => form.setData('branch', e.target.value)}
                                type="text"
                                spellCheck={false}
                                autoComplete="off"
                                placeholder={defaults.branch}
                                className="min-w-0 flex-1 bg-transparent font-ui-mono text-[12px]/4 text-fg-primary outline-none placeholder:text-fg-faint"
                            />
                        </div>
                        {form.errors.branch ? <p className="text-[12px]/4 text-status-down">{form.errors.branch}</p> : null}
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="code-folder" className={label}>
                            {trans('Folder')}
                        </label>
                        <div className={field}>
                            <FilledIcon name="folder-fill" size={14} className="text-fg-muted" />
                            <input
                                id="code-folder"
                                value={form.data.folder}
                                onChange={(e) => form.setData('folder', e.target.value)}
                                type="text"
                                spellCheck={false}
                                autoComplete="off"
                                placeholder={trans('The repository root')}
                                className="min-w-0 flex-1 bg-transparent font-ui-mono text-[12px]/4 text-fg-primary outline-none placeholder:text-fg-faint"
                            />
                        </div>
                        {form.errors.folder ? <p className="text-[12px]/4 text-status-down">{form.errors.folder}</p> : null}
                    </div>

                    {dirty ? (
                        <div className="flex justify-end">
                            <DashButton size="sm" label={trans('Save')} disabled={!form.data.repo} loading={form.processing} onClick={save} />
                        </div>
                    ) : null}
                </>
            ) : repository ? (
                <>
                    <div className="flex flex-col gap-1.5">
                        <span className={label}>{trans('Repository')}</span>
                        <div className={field}>
                            <BrandLogo name="github" size={14} />
                            <span className="truncate text-[13px]/5 text-fg-primary">{repository.repo}</span>
                            {repository.private ? <FilledIcon name="lock-fill" size={12} className="text-fg-muted" /> : null}
                        </div>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <span className={label}>{trans('Branch')}</span>
                        <div className={field}>
                            <FilledIcon name="branch-fill" size={14} className="text-fg-muted" />
                            <span className="truncate font-ui-mono text-[12px]/4 text-fg-primary">{repository.branch}</span>
                        </div>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <span className={label}>{trans('Folder')}</span>
                        <div className={field}>
                            <FilledIcon name="folder-fill" size={14} className="text-fg-muted" />
                            <span className="truncate font-ui-mono text-[12px]/4 text-fg-primary">{folderLabel}</span>
                        </div>
                    </div>
                </>
            ) : (
                <p className="text-[12px]/[18px] text-fg-tertiary">
                    {connected
                        ? trans('No repository yet. Someone who can manage machines picks where these files go.')
                        : canManage
                          ? trans('Connect GitHub, then pick the repository these files go to.')
                          : trans('GitHub isn’t connected yet. Someone who can manage machines can connect it.')}
                </p>
            )}

            {repository ? (
                <p className="text-[12px]/[18px] text-fg-tertiary">
                    {trans('Open pull request sends these files to :branch on :repo. Pull requests that change them show up in', { branch: repository.branch, repo: repository.repo }) + ' '}
                    <Link href={onWorkspace(codeRoutes.changes(slug)).url} className="underline decoration-edge-strong underline-offset-2 transition-colors duration-150 hover:text-fg-secondary">
                        {trans('Review changes')}
                    </Link>
                    .
                </p>
            ) : null}

            {repository?.pullRequest ? (
                <a href={repository.pullRequest.url} target="_blank" rel="noopener" className="flex h-[34px] items-center gap-2 rounded-lg px-2.5 text-[13px]/5 transition-colors duration-150 hover:bg-edge">
                    <BrandLogo name="github" size={14} />
                    <span className="font-medium text-fg-primary">
                        {trans('Pull request #:number', {
                            number: String(repository.pullRequest.number),
                        })}
                    </span>
                    <span className="grow" />
                    <span className="text-[12px]/4 text-fg-tertiary">{trans('View on GitHub')}</span>
                    <FilledIcon name="open-fill" size={12} className="text-fg-muted" />
                </a>
            ) : null}
        </>
    );
}
