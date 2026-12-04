/** resources/js/pages/workspace/code/SetUpCode.vue */
import { Copy } from 'lucide-react';
import { useState } from 'react';
import CodeLines from '@/ui/components/code/CodeLines';
import { copyText } from '@/ui/components/code/yaml';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashHeader from '@/ui/components/dash/DashHeader';
import DashTray from '@/ui/components/dash/DashTray';
import EmptyArt from '@/ui/components/dash/EmptyArt';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { trans } from '@/ui/lib/i18n';
import { Head } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import codeRoutes from '@/ui/routes/workspace/code';
import projectsRoutes from '@/ui/routes/workspace/projects';
import type { Workspace } from '@/ui/types';

type Tile = { key: string; label: string };

type Props = {
    workspace: Workspace;
    project: {
        uid: string;
        name: string;
        environment: string;
        slug: string;
        file: string[];
    } | null;
    projects: { uid: string; name: string }[];
    mcpUrl: string;
    source: {
        app: string | null;
        repo: string | null;
        url: string | null;
        branch: string | null;
        commit: string | null;
        upload: boolean;
        deployed: boolean;
        stack: { slug: string; name: string } | null;
    } | null;
};

const NEW_BRANCH = 'add-serveros';

const common: Tile[] = [
    { key: 'next', label: 'Next.js' },
    { key: 'laravel', label: 'Laravel' },
    { key: 'django', label: 'Django' },
    { key: 'node', label: 'Node.js' },
    { key: 'bun', label: 'Bun' },
    { key: 'astro', label: 'Astro' },
];

export default function SetUpCode({ workspace, project, mcpUrl, source }: Props) {
    const found = source?.stack ?? null;
    const foundKey = found ? (found.slug === 'nextjs' ? 'next' : found.slug) : null;
    const stacks: Tile[] = found && foundKey && !common.some((tile) => tile.key === foundKey) ? [{ key: foundKey, label: found.name }, ...common.slice(0, 5)] : common;

    const modes = [
        { key: 'agent' as const, label: trans('Agent setup') },
        { key: 'manual' as const, label: trans('Manual setup') },
    ];

    const [stack, setStack] = useState<string | null>(foundKey);
    const [mode, setMode] = useState<'agent' | 'manual'>('agent');
    const [expanded, setExpanded] = useState(false);

    const stackLabel = stacks.find((entry) => entry.key === stack)?.label ?? '';
    const repoName = source?.repo ?? null;
    const promptTitle = mode === 'manual' ? 'serveros.yml' : stackLabel ? trans(':stack guide', { stack: stackLabel }) : trans('Agent prompt');

    const guide: string[] = (() => {
        if (!project) return [];

        const name = project.name;

        return [
            trans('# Set up ServerOS for :repo', { repo: repoName ?? name }),
            '',
            trans('Write serveros.yml at the root of the repo. Describe what :project runs today, not what it should run one day.', { project: name }),
            '',
            trans('Read the live setup with the ServerOS MCP server first. It can see machines and services, but it can’t change them and never returns secret values.'),
            '',
            trans('Write secrets as :ref, never the values.', {
                ref: '${{ secrets.NAME }}',
            }),
            '',
            trans('## Before you start'),
            '',
            trans('- Add the ServerOS MCP server to your agent: :url', {
                url: mcpUrl,
            }),
            ...(stackLabel
                ? [
                      trans('- :project is a :stack app. Leave its build as it is.', {
                          project: name,
                          stack: stackLabel,
                      }),
                  ]
                : []),
            trans('- Work on a new branch: git checkout -b :branch', {
                branch: NEW_BRANCH,
            }),
            '',
            trans('## What to write'),
            '',
            trans('- serveros.yml, with one entry per service :project runs: its machine, domain, port and environment.', { project: name }),
            '',
            trans('## Start from this'),
            '',
        ];
    })();

    const prompt = [...guide.map((text) => ({ text, heading: text.startsWith('#') })), ...(project?.file ?? []).map((text) => ({ text, heading: false }))];

    function copyPrompt(): void {
        void copyText(prompt.map((line) => line.text).join('\n') + '\n', trans('Copied the prompt. Paste it into your agent.'));
    }

    function copyFile(): void {
        if (!project) return;

        void copyText(project.file.join('\n') + '\n', trans('Copied serveros.yml'));
    }

    const codeUrl = onWorkspace(codeRoutes.index(workspace.slug)).url;

    return (
        <>
            <Head title={trans('Set up code')} />

            <DashHeader
                crumbs={
                    project
                        ? [
                              { label: trans('Code'), href: codeUrl },
                              { label: project.name, logo: stack ?? undefined },
                          ]
                        : [{ label: trans('Code'), href: codeUrl }, { label: trans('Set up') }]
                }
            />

            {!project ? (
                <div className="flex min-h-full flex-col items-center justify-center gap-5 px-6 py-16 text-center">
                    <EmptyArt kind="project-graph" />
                    <div className="flex max-w-sm flex-col gap-1">
                        <h1 className="text-[15px]/6 font-medium tracking-[-0.01em] text-fg-primary">{trans('Add a project first')}</h1>
                        <p className="text-[13px]/5 text-fg-tertiary">{trans('Code is set up one project at a time. Make a project, then come back to manage it with code.')}</p>
                    </div>
                    <DashButton variant="primary" href={onWorkspace(projectsRoutes.index(workspace.slug)).url} label={trans('Go to projects')} />
                </div>
            ) : (
                <div className="flex justify-center px-5 pt-[52px] pb-14 sm:px-8">
                    <div className="flex w-full max-w-[824px] flex-col">
                        <div className="flex">
                            <div className="hidden w-16 shrink-0 sm:block" />
                            <div className="flex min-w-0 flex-1 flex-col gap-2">
                                <div className="flex items-center gap-2 pb-1">
                                    {source?.repo && source.url ? (
                                        <>
                                            <BrandLogo name="github" size={14} />
                                            <p className="text-[13px]/5 text-fg-tertiary">
                                                {trans('Deployed from') + ' '}
                                                <a href={source.url} target="_blank" rel="noopener" className="font-medium text-[#3d5ee0] transition-colors duration-150 hover:underline dark:text-[#87a3ff]">
                                                    {source.repo}
                                                </a>
                                                {source.branch
                                                    ? ' ' +
                                                      trans('on :branch', {
                                                          branch: source.branch,
                                                      })
                                                    : null}
                                                {source.commit
                                                    ? ' ' +
                                                      trans('at :commit', {
                                                          commit: source.commit,
                                                      })
                                                    : null}
                                            </p>
                                        </>
                                    ) : (
                                        <>
                                            <FilledIcon name="info-fill" size={14} className="text-fg-muted" />
                                            <p className="text-[13px]/5 text-fg-tertiary">
                                                {!source?.deployed
                                                    ? trans(':project hasn’t been deployed yet, so there’s no repository to read.', { project: project.name })
                                                    : source.upload
                                                      ? trans(':project was deployed from an upload, not a GitHub repository.', { project: project.name })
                                                      : trans(':project wasn’t deployed from a GitHub repository.', { project: project.name })}
                                            </p>
                                        </>
                                    )}
                                </div>
                                <h1 className="text-[28px]/9 font-medium tracking-[-0.4px] text-fg-primary">
                                    {trans('Manage :project with code', {
                                        project: project.name,
                                    })}
                                </h1>
                                <p className="text-[14px]/[22px] text-fg-tertiary">{trans('Your agent writes serveros.yml from what :project runs today. Nothing changes on your servers.', { project: project.name })}</p>
                            </div>
                        </div>

                        <section className="flex">
                            <div className="hidden w-16 shrink-0 flex-col items-center pt-11 sm:flex">
                                {stack ? (
                                    <span className="flex size-6 items-center justify-center rounded-full bg-[rgb(62_196_109/0.14)] text-status-live">
                                        <FilledIcon name="check" size={14} />
                                    </span>
                                ) : (
                                    <span className="flex size-6 items-center justify-center rounded-full bg-fg-primary text-[12px]/4 font-medium text-surface-main">1</span>
                                )}
                                <span className="mt-1.5 w-px grow bg-edge-control" />
                            </div>
                            <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-11">
                                <h2 className="text-[15px]/6 font-medium text-fg-primary">{trans('Pick your stack')}</h2>
                                <p className="text-[14px]/[22px] text-fg-tertiary">
                                    {found && source?.app
                                        ? trans('We found :stack in the last deploy of :app.', {
                                              stack: found.name,
                                              app: source.app,
                                          })
                                        : trans('We couldn’t tell from a deploy. Pick the one :project uses.', { project: project.name })}
                                </p>
                                <div className="mt-3.5 grid grid-cols-3 gap-2 md:grid-cols-6" role="radiogroup" aria-label={trans('Stack')}>
                                    {stacks.map((entry) => (
                                        <button
                                            key={entry.key}
                                            type="button"
                                            role="radio"
                                            aria-checked={stack === entry.key}
                                            className={cn(
                                                'flex h-[88px] flex-col items-center justify-center gap-2 rounded-[10px] border-[0.5px] transition-colors duration-150',
                                                stack === entry.key ? 'border-[#383838] bg-surface-badge shadow-card' : 'border-edge-tabs hover:bg-surface-hover',
                                            )}
                                            onClick={() => setStack(entry.key)}
                                        >
                                            <BrandLogo name={entry.key} size={28} />
                                            <span className={cn('text-[13px]/5 font-medium', stack === entry.key ? 'text-fg-primary' : 'text-fg-muted')}>{entry.label}</span>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        </section>

                        <section className="flex">
                            <div className="hidden w-16 shrink-0 flex-col items-center sm:flex">
                                <span className="h-10 w-px bg-edge-control" />
                                <span className="flex size-6 items-center justify-center rounded-full bg-fg-primary text-[12px]/4 font-medium text-surface-main">2</span>
                                <span className="w-px grow bg-edge-control" />
                            </div>
                            <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-10">
                                <div className="flex flex-wrap items-center gap-2">
                                    <h2 className="text-[15px]/6 font-medium text-fg-primary">{trans('Prompt your agent')}</h2>
                                    <span className="grow" />
                                    <div className="flex items-center gap-0.5 rounded-lg border-[0.5px] border-edge-row bg-surface-field p-0.5 shadow-[inset_0_1px_2px_rgb(0_0_0/0.4)]" role="tablist">
                                        {modes.map((option) => (
                                            <button
                                                key={option.key}
                                                type="button"
                                                role="tab"
                                                aria-selected={mode === option.key}
                                                className={cn(
                                                    'flex h-[26px] items-center rounded-md px-3 text-[12px]/4 font-medium transition-colors duration-150',
                                                    mode === option.key ? 'border-[0.5px] border-edge-tile bg-white text-fg-primary shadow-card dark:border-[#404040] dark:bg-[#2b2b2b]' : 'text-fg-muted hover:text-fg-secondary',
                                                )}
                                                onClick={() => setMode(option.key)}
                                            >
                                                {option.label}
                                            </button>
                                        ))}
                                    </div>
                                </div>
                                <p className="text-[14px]/[22px] text-fg-tertiary">
                                    {mode === 'agent'
                                        ? trans('Paste it into any AI coding agent. It writes serveros.yml for :project.', { project: project.name })
                                        : repoName
                                          ? trans('Add this as serveros.yml at the root of :repo. We wrote it from what :project runs today.', {
                                                repo: repoName,
                                                project: project.name,
                                            })
                                          : trans('Add this as serveros.yml at the root of :project’s repository. We wrote it from what :project runs today.', { project: project.name })}
                                </p>

                                <DashTray
                                    className="mt-3.5"
                                    icon={mode === 'agent' ? 'layers-fill' : 'file-fill'}
                                    title={
                                        <span className="inline-flex items-center gap-[9px] align-top font-ui-mono text-[12px]/5 font-normal tracking-normal text-fg-secondary">
                                            {mode === 'agent' && stack ? <BrandLogo name={stack} size={14} /> : null}
                                            {promptTitle}
                                        </span>
                                    }
                                    panelClass="px-[5px] pt-3 pb-[5px]"
                                    actions={
                                        mode === 'agent' ? (
                                            <DashButton variant="primary" icon={Copy} label={trans('Copy prompt')} onClick={copyPrompt} />
                                        ) : (
                                            <DashButton variant="primary" icon={Copy} label={trans('Copy file')} onClick={copyFile} />
                                        )
                                    }
                                >
                                    {mode === 'agent' ? (
                                        <div className={cn('relative overflow-hidden rounded-lg border-[0.5px] border-edge-row bg-surface-field shadow-[inset_0_1px_2px_rgb(0_0_0/0.4)]', expanded ? '' : 'h-[204px]')}>
                                            <div className={cn('flex flex-col px-[17.5px] pt-[15.5px] font-ui-mono text-[12px]/5', expanded ? 'pb-14 break-words whitespace-pre-wrap' : 'whitespace-pre')}>
                                                {prompt.map((line, index) => (
                                                    <p key={index} className={cn('min-h-5', line.heading ? 'text-fg-primary' : 'text-fg-tertiary')}>
                                                        {line.text}
                                                    </p>
                                                ))}
                                            </div>
                                            {!expanded ? (
                                                <>
                                                    <div className="pointer-events-none absolute inset-y-0 right-0 w-20 bg-gradient-to-r from-transparent to-(--dash-bg-field)" />
                                                    <div className="pointer-events-none absolute inset-x-0 bottom-0 h-[84px] bg-gradient-to-b from-transparent to-(--dash-bg-field) to-70%" />
                                                </>
                                            ) : null}
                                            <button
                                                type="button"
                                                className="absolute bottom-3.5 left-1/2 flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-full border-[0.5px] border-edge-strong bg-surface-badge pr-3 pl-2.5 text-[12px]/4 font-medium text-fg-primary shadow-card transition-colors duration-150 hover:bg-surface-tile"
                                                aria-expanded={expanded}
                                                onClick={() => setExpanded(!expanded)}
                                            >
                                                <FilledIcon name="open-fill" size={12} className="text-fg-muted" />
                                                {expanded ? trans('Show less') : trans('Expand prompt')}
                                            </button>
                                        </div>
                                    ) : (
                                        <div className="max-h-[420px] overflow-auto rounded-lg border-[0.5px] border-edge-row bg-surface-field shadow-[inset_0_1px_2px_rgb(0_0_0/0.4)]">
                                            <CodeLines lines={project.file} />
                                        </div>
                                    )}
                                </DashTray>
                            </div>
                        </section>

                        <section className="flex">
                            <div className="hidden w-16 shrink-0 flex-col items-center sm:flex">
                                <span className="mb-1.5 h-[34px] w-px bg-edge-control" />
                                <span className="flex size-6 items-center justify-center rounded-full border border-edge-tile bg-surface-main text-[12px]/4 font-medium text-fg-muted">3</span>
                            </div>
                            <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-10">
                                <h2 className="text-[15px]/6 font-medium text-fg-primary">{trans('Push it and open a pull request')}</h2>
                                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[14px]/[22px] text-fg-tertiary">
                                    <span>{trans('When your agent is done, run')}</span>
                                    <code className="rounded-md border-[0.5px] border-edge-control bg-surface-badge px-[7px] py-px font-ui-mono text-[12px]/5 text-fg-primary">git push -u origin {NEW_BRANCH}</code>
                                    <span>{trans('and open a pull request.')}</span>
                                </div>
                                <p className="text-[14px]/[22px] text-fg-tertiary">{trans('ServerOS can’t apply changes from code yet, so merging it changes nothing on your servers.')}</p>
                            </div>
                        </section>
                    </div>
                </div>
            )}
        </>
    );
}
