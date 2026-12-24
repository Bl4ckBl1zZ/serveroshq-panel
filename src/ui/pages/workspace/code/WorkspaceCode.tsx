/** resources/js/pages/workspace/code/WorkspaceCode.vue */
import { Copy } from 'lucide-react';
import { useState } from 'react';
import CodeLines from '@/ui/components/code/CodeLines';
import FileTree from '@/ui/components/code/FileTree';
import RailNote from '@/ui/components/code/RailNote';
import RailSection from '@/ui/components/code/RailSection';
import RepositoryForm from '@/ui/components/code/RepositoryForm';
import type { CodeRepository } from '@/ui/components/code/RepositoryForm';
import { copyText } from '@/ui/components/code/yaml';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTray from '@/ui/components/dash/DashTray';
import EmptyArt from '@/ui/components/dash/EmptyArt';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { FilledIconName } from '@/ui/components/icons/filledIcons';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/ui/components/ui/tooltip';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import codeRoutes from '@/ui/routes/workspace/code';
import machinesRoutes from '@/ui/routes/workspace/machines';
import type { Workspace } from '@/ui/types';

type CodeFile = { path: string; lines: string[] };

type Props = {
    workspace: Workspace;
    code: {
        files: CodeFile[];
        machines: number;
        services: number;
        monitors: number;
        projects: number;
        secrets: number;
        open: string | null;
    };
    github: {
        enabled: boolean;
        connected: boolean;
        account: string | null;
        connectUrl: string | null;
    };
    repository: CodeRepository | null;
    defaults: { branch: string; folder: string };
    canManage: boolean;
    needsLook: {
        title: string;
        body: string;
        icon: FilledIconName;
        path: string;
    }[];
};

const NEEDS_LOOK_SHOWN = 4;

function counted(count: number, one: string, many: string): string {
    return count === 1 ? trans(one) : trans(many, { count: String(count) });
}

export default function WorkspaceCode({ workspace, code, github, repository, defaults, canManage, needsLook }: Props) {
    const paths = code.files.map((file) => file.path);
    const folderNames = [...new Set(paths.filter((path) => path.includes('/')).map((path) => path.slice(0, path.indexOf('/'))))];
    const flagged = needsLook.map((item) => item.path);

    // What this page is for, as three steps, each ticked once it's done.
    const steps = [
        {
            title: trans('Read the files'),
            body: trans(':machines, :services and :monitors, in :files files below.', {
                machines: counted(code.machines, '1 machine', ':count machines'),
                services: counted(code.services, '1 service', ':count services'),
                monitors: counted(code.monitors, '1 monitor', ':count monitors'),
                files: String(code.files.length),
            }),
            done: false,
            href: null,
            action: null,
        },
        {
            title: trans('Send them to GitHub'),
            body: repository ? trans('They go to :repo.', { repo: repository.repo }) : trans('Connect GitHub and pick a repository on the right.'),
            done: repository !== null,
            href: null,
            action: null,
        },
        {
            title: trans('Change things by pull request'),
            body: trans('Pull requests that change these files show up here for review before anything changes.'),
            done: false,
            href: onWorkspace(codeRoutes.changes(workspace.slug)).url,
            action: trans('Review changes'),
        },
    ];

    const [selected, setSelected] = useState<string | null>(code.open);
    const [openFolders, setOpenFolders] = useState<string[]>(code.open?.includes('/') ? [code.open.slice(0, code.open.indexOf('/'))] : []);

    const allOpen = folderNames.every((name) => openFolders.includes(name));
    const current = code.files.find((file) => file.path === selected) ?? null;
    const currentPath = current?.path ?? '';
    const currentFolder = currentPath.includes('/') ? currentPath.slice(0, currentPath.lastIndexOf('/') + 1) : '';
    const currentName = currentPath.slice(currentFolder.length);
    const empty = code.machines === 0;

    function toggleAll(): void {
        setOpenFolders(allOpen ? [] : [...folderNames]);
    }

    function copyFile(): void {
        if (!current) return;

        void copyText(current.lines.join('\n') + '\n', trans('Copied :file', { file: current.path }));
    }

    const [sending, setSending] = useState(false);
    const [allNeedsLook, setAllNeedsLook] = useState(false);
    const [tipOpen, setTipOpen] = useState(false);
    const shownNeedsLook = allNeedsLook ? needsLook : needsLook.slice(0, NEEDS_LOOK_SHOWN);
    const blocked = !canManage
        ? trans('Only people who can manage machines can send these files to GitHub.')
        : !github.connected
          ? trans('Connect GitHub first.')
          : !repository
            ? trans('Pick a repository under Send to GitHub first.')
            : null;

    function openPullRequest(): void {
        router.post(
            onWorkspace(codeRoutes.pullRequest(workspace.slug)).url,
            {},
            {
                preserveScroll: true,
                onStart: () => setSending(true),
                onFinish: () => setSending(false),
            },
        );
    }

    function downloadZip(): void {
        window.location.assign(onWorkspace(codeRoutes.download(workspace.slug)).url);
    }

    function lookAt(path: string): void {
        setSelected(path);
        setOpenFolders([...new Set([...openFolders, path.split('/')[0]])]);
    }

    return (
        <>
            <Head title={trans('Workspace as code')} />

            <DashHeader
                crumbs={[{ label: trans('Config as code') }]}
                actions={
                    !empty ? (
                        <>
                            <DashButton icon="zip-fill" label={trans('Download zip')} onClick={downloadZip} />
                            {repository?.pullRequest ? (
                                <DashButton href={repository.pullRequest.url} external>
                                    <BrandLogo name="github" size={16} />
                                    {trans('View on GitHub')}
                                </DashButton>
                            ) : null}
                            <TooltipProvider delayDuration={100}>
                                <Tooltip open={blocked === null ? false : tipOpen} onOpenChange={setTipOpen}>
                                    <TooltipTrigger asChild>
                                        <span className="inline-flex" tabIndex={blocked === null ? undefined : 0}>
                                            <DashButton variant="primary" label={trans('Open pull request')} disabled={blocked !== null} loading={sending} onClick={openPullRequest} />
                                        </span>
                                    </TooltipTrigger>
                                    <TooltipContent side="bottom" align="end" className="max-w-64 px-3 py-2 text-left text-[13px]/5">
                                        {blocked}
                                    </TooltipContent>
                                </Tooltip>
                            </TooltipProvider>
                        </>
                    ) : undefined
                }
            />

            {empty ? (
                <div className="flex min-h-full flex-col items-center justify-center gap-5 px-6 py-16 text-center">
                    <EmptyArt kind="project-graph" />
                    <div className="flex max-w-sm flex-col gap-1">
                        <h1 className="text-[15px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('Nothing to write yet')}</h1>
                        <p className="text-[13px]/5 text-fg-tertiary">{trans('Connect a machine and we write what runs on it as files you can keep in GitHub.')}</p>
                    </div>
                    <DashButton variant="primary" href={onWorkspace(machinesRoutes.index(workspace.slug)).url} label={trans('Connect a machine')} />
                </div>
            ) : (
                <div className="flex min-h-full flex-col xl:h-full">
                    <div className="flex shrink-0 flex-col gap-1 border-b-[0.5px] border-edge-tabs px-6 pt-5 pb-[18px]">
                        <h1 className="text-[20px]/7 font-medium text-fg-primary">{trans('Your setup as files')}</h1>
                        <p className="max-w-[720px] text-[13px]/5 text-fg-tertiary">
                            {trans(
                                'ServerOS writes down what runs on your machines as YAML files. Keep them in a GitHub repository and every change to your setup becomes a pull request you can read, review and roll back. Nothing on your servers changes.',
                            )}
                        </p>
                        <ol className="mt-4 grid gap-3 sm:grid-cols-3">
                            {steps.map((step, index) => (
                                <li key={step.title} className="flex min-w-0 gap-3 rounded-[10px] border-[0.5px] border-edge-card bg-surface-card px-3.5 py-3">
                                    <span
                                        className={cn(
                                            'flex size-5 shrink-0 items-center justify-center rounded-full text-[11px]/3.5 font-medium',
                                            step.done ? 'bg-status-live/15 text-status-live' : 'bg-surface-badge text-fg-tertiary',
                                        )}
                                        aria-hidden="true"
                                    >
                                        {step.done ? <FilledIcon name="check" size={11} /> : index + 1}
                                    </span>
                                    <span className="flex min-w-0 flex-col gap-0.5">
                                        <span className="text-[13px]/5 font-medium text-fg-primary">{step.title}</span>
                                        <span className="text-[12.5px]/4.5 text-fg-tertiary">{step.body}</span>
                                        {step.href ? (
                                            <Link
                                                href={step.href}
                                                className="mt-0.5 self-start text-[12.5px]/4.5 font-medium text-fg-secondary underline-offset-4 hover:text-fg-primary hover:underline"
                                            >
                                                {step.action}
                                            </Link>
                                        ) : null}
                                    </span>
                                </li>
                            ))}
                        </ol>
                    </div>

                    <div className="flex flex-col xl:min-h-0 xl:flex-1 xl:flex-row">
                        <div className="flex flex-col px-6 pt-4 pb-6 xl:min-w-0 xl:flex-1">
                            <DashTray
                                icon="folder-fill"
                                title={trans('Files')}
                                meta={String(code.files.length)}
                                panelClass="pt-3"
                                className="min-h-[480px] xl:min-h-0 xl:flex-1"
                                actions={
                                    folderNames.length ? (
                                        <button type="button" className="text-[12px]/4 font-medium text-fg-secondary transition-colors duration-150 hover:text-fg-primary" onClick={toggleAll}>
                                            {allOpen ? trans('Collapse all') : trans('Expand all')}
                                        </button>
                                    ) : undefined
                                }
                            >
                                <div className="flex min-h-0 flex-1 flex-col md:flex-row">
                                    <FileTree open={openFolders} onOpenChange={setOpenFolders} className="shrink-0 overflow-y-auto md:w-[232px]" paths={paths} selected={selected} flagged={flagged} onSelect={setSelected} />

                                    <div className="flex min-h-[320px] min-w-0 flex-1 flex-col border-t-[0.5px] border-edge-tabs bg-surface-field md:border-t-0 md:border-l-[0.5px]">
                                        {current ? (
                                            <>
                                                <div className="flex h-11 shrink-0 items-center gap-2 border-b-[0.5px] border-edge-tabs pr-2.5 pl-4">
                                                    <FilledIcon name="file-fill" className="text-fg-muted" />
                                                    <span className="min-w-0 truncate font-ui-mono text-[12px]/4 text-fg-primary">
                                                        <span className="text-fg-muted">{currentFolder}</span>
                                                        {currentName}
                                                    </span>
                                                    <span className="grow" />
                                                    <span className="shrink-0 text-[12px]/4 text-fg-faint">
                                                        {trans(':count lines', {
                                                            count: String(current.lines.length),
                                                        })}
                                                    </span>
                                                    <DashButton icon={Copy} label={trans('Copy')} onClick={copyFile} />
                                                </div>
                                                <div className="min-h-0 flex-1 overflow-auto">
                                                    <CodeLines lines={current.lines} />
                                                </div>
                                            </>
                                        ) : (
                                            <p className="m-auto text-[13px]/5 text-fg-muted">{trans('Pick a file to see it here.')}</p>
                                        )}
                                    </div>
                                </div>
                            </DashTray>
                        </div>

                        <aside className="flex shrink-0 flex-col border-t-[0.5px] border-edge-tabs p-5 xl:w-[316px] xl:overflow-y-auto xl:border-t-0 xl:border-l-[0.5px]">
                            <RailSection
                                title={trans('Send to GitHub')}
                                first
                                aside={
                                    github.connectUrl ? (
                                        <a href={github.connectUrl} className="text-[12px]/4 font-medium text-fg-secondary transition-colors duration-150 hover:text-fg-primary">
                                            {trans('Connect GitHub')}
                                        </a>
                                    ) : undefined
                                }
                            >
                                <RepositoryForm slug={workspace.slug} repository={repository} defaults={defaults} canManage={canManage} connected={github.connected} />
                            </RailSection>

                            <RailSection title={trans('Stays in ServerOS')}>
                                <RailNote
                                    icon="key-fill"
                                    title={
                                        code.secrets
                                            ? trans(':count secrets', {
                                                  count: String(code.secrets),
                                              })
                                            : trans('Secrets')
                                    }
                                >
                                    {trans('The files say') + ' '}
                                    <span className="font-ui-mono text-[#3d5ee0] dark:text-[#87a3ff]">{'${{ secrets.NAME }}'}</span>
                                    {trans(', never the value.')}
                                </RailNote>
                                <RailNote icon="activity-fill" title={trans('Logs, activity and backups')}>
                                    {trans('History stays in the panel, not in git.')}
                                </RailNote>
                            </RailSection>

                            {needsLook.length ? (
                                <RailSection title={trans('Left out of the files')} aside={<span className="text-[12px]/4 font-medium text-fg-muted">{needsLook.length}</span>}>
                                    {shownNeedsLook.map((item, index) => (
                                        <button key={`${index}-${item.title}`} type="button" className="text-left" onClick={() => lookAt(item.path)}>
                                            <RailNote icon={item.icon} title={item.title}>
                                                {item.body}
                                            </RailNote>
                                        </button>
                                    ))}
                                    {needsLook.length > NEEDS_LOOK_SHOWN ? (
                                        <button
                                            type="button"
                                            className="self-start pl-[30px] text-[12px]/4 font-medium text-fg-secondary transition-colors duration-150 hover:text-fg-primary"
                                            onClick={() => setAllNeedsLook(!allNeedsLook)}
                                        >
                                            {allNeedsLook
                                                ? trans('Show fewer')
                                                : trans('Show :count more', {
                                                      count: String(needsLook.length - NEEDS_LOOK_SHOWN),
                                                  })}
                                        </button>
                                    ) : null}
                                </RailSection>
                            ) : null}
                        </aside>
                    </div>
                </div>
            )}
        </>
    );
}
