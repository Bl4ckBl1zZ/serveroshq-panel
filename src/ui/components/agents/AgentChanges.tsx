/** resources/js/components/agents/AgentChanges.vue */
import { ChevronRight, FileDiff, GitPullRequest } from 'lucide-react';
import { useEffect, useState } from 'react';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import runsRoutes from '@/ui/routes/workspace/agents/runs';
import type { AgentDetail } from './agentTasks';

type ChangedFile = {
    path: string;
    status: string;
    additions: number;
    deletions: number;
    patch: string | null;
};

type Line = { kind: 'add' | 'del' | 'ctx' | 'hunk'; text: string; n: string };

function lines(patch: string): Line[] {
    const out: Line[] = [];
    let oldN = 0;
    let newN = 0;
    for (const raw of patch.split('\n')) {
        const hunk = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
        if (hunk) {
            oldN = Number(hunk[1]);
            newN = Number(hunk[2]);
            out.push({ kind: 'hunk', text: raw, n: '' });
        } else if (raw.startsWith('+')) {
            out.push({ kind: 'add', text: raw.slice(1), n: String(newN++) });
        } else if (raw.startsWith('-')) {
            out.push({ kind: 'del', text: raw.slice(1), n: String(oldN++) });
        } else if (!raw.startsWith('\\')) {
            oldN++;
            out.push({ kind: 'ctx', text: raw.slice(1), n: String(newN++) });
        }
    }

    return out;
}

const tone: Record<Line['kind'], string> = {
    add: 'bg-(--ds-green)/10 text-(--ds-text)',
    del: 'bg-(--ds-red)/10 text-(--ds-text)',
    ctx: 'text-(--ds-text-secondary)',
    hunk: 'bg-(--ds-blue)/8 text-(--ds-text-muted)',
};
const mark: Record<Line['kind'], string> = {
    add: '+',
    del: '-',
    ctx: ' ',
    hunk: '',
};

function split(path: string): [string, string] {
    const at = path.lastIndexOf('/');

    return at === -1 ? ['', path] : [path.slice(0, at + 1), path.slice(at + 1)];
}

const statusLetter: Record<string, string> = {
    added: 'A',
    removed: 'D',
    modified: 'M',
    renamed: 'R',
};

export default function AgentChanges({ taskId, agent, className }: { taskId: number; agent: AgentDetail | null; className?: string }) {
    const page = usePage<{ workspace: { slug: string } }>();
    const slug = page.props.workspace.slug;

    const [files, setFiles] = useState<ChangedFile[]>([]);
    const [loading, setLoading] = useState(false);
    const [unavailable, setUnavailable] = useState(false);
    const [open, setOpen] = useState<Record<string, boolean>>({});

    // Only when it's another agent or another PR, not on every poll of the page.
    const run = agent?.run;
    const pr = agent?.pr;
    useEffect(() => {
        let stale = false;
        const timer = setTimeout(() => {
            setFiles([]);
            setUnavailable(false);
            if (!pr || run === undefined) return;
            setLoading(true);
            void (async () => {
                try {
                    const response = await fetch(onWorkspace(runsRoutes.changes({ workspace: slug, task: taskId, run })).url, {
                        credentials: 'same-origin',
                        headers: { Accept: 'application/json' },
                    });
                    const data = response.ok ? ((await response.json()) as { files?: ChangedFile[]; unavailable?: boolean }) : null;
                    if (stale) return;
                    const got = data?.files ?? [];
                    setFiles(got);
                    setUnavailable(!data || data.unavailable === true);
                    setOpen((was) => {
                        const next = { ...was };
                        for (const file of got) next[file.path] ??= (file.patch?.split('\n').length ?? 0) < 400;
                        return next;
                    });
                } catch {
                    if (!stale) setUnavailable(true);
                } finally {
                    if (!stale) setLoading(false);
                }
            })();
        });
        return () => {
            stale = true;
            clearTimeout(timer);
        };
    }, [run, pr, slug, taskId]);

    const totals = {
        additions: files.reduce((n, f) => n + f.additions, 0),
        deletions: files.reduce((n, f) => n + f.deletions, 0),
    };

    return (
        <div className={cn('flex min-h-0 flex-1 flex-col', className)}>
            {!agent?.pr || (!loading && !files.length) ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
                    <div className="ds-icon-chip" aria-hidden="true">
                        <FileDiff className="size-4.5" strokeWidth={1.75} />
                    </div>
                    <p className="text-[15px]/6 font-medium text-(--ds-text)">
                        {!agent
                            ? trans('No changes yet.')
                            : agent.state === 'running'
                              ? trans('The changes show here once it opens a pull request.')
                              : agent.pr && unavailable
                                ? trans('GitHub didn’t send the changes.')
                                : trans('This agent didn’t change any code.')}
                    </p>
                    {agent?.pr && unavailable ? (
                        <a href={`${agent.pr}/files`} target="_blank" rel="noopener" className="text-[13px]/5 text-(--ds-blue) hover:underline hover:underline-offset-4">
                            {trans('Open them on GitHub')}
                        </a>
                    ) : null}
                </div>
            ) : loading ? (
                <div className="flex flex-col gap-2 p-4" aria-busy="true">
                    {[1, 2, 3].map((i) => (
                        <div key={i} className="h-9 animate-pulse rounded-[9px] bg-(--ds-subtle)" />
                    ))}
                </div>
            ) : (
                <div className="min-h-0 flex-1 overflow-y-auto">
                    <div className="sticky top-0 z-10 flex items-center gap-2 border-b border-(--ds-divider) bg-(--ds-panel) px-4 py-2.5 text-[12.5px]/4">
                        <span className="font-medium text-(--ds-text)">
                            {files.length === 1
                                ? trans('1 file changed')
                                : trans(':count files changed', {
                                      count: String(files.length),
                                  })}
                        </span>
                        <span className="text-(--ds-green) tabular-nums">+{totals.additions}</span>
                        <span className="text-(--ds-red) tabular-nums">-{totals.deletions}</span>
                        <a href={agent.pr} target="_blank" rel="noopener" className="ml-auto inline-flex items-center gap-1 text-(--ds-text-muted) hover:text-(--ds-text)">
                            <GitPullRequest className="size-3.5" strokeWidth={1.75} />
                            {trans('Review on GitHub')}
                        </a>
                    </div>

                    {files.map((file) => (
                        <section key={file.path} className="border-b border-(--ds-divider)">
                            <button
                                type="button"
                                className="flex w-full cursor-pointer items-center gap-2 px-4 py-2.5 text-left text-[12.5px]/4 hover:bg-(--ds-row-hover)"
                                aria-expanded={open[file.path]}
                                onClick={() => setOpen({ ...open, [file.path]: !open[file.path] })}
                            >
                                <ChevronRight className={cn('size-3.5 shrink-0 text-(--ds-text-faint) transition-transform', open[file.path] && 'rotate-90')} strokeWidth={2} />
                                <span className="w-3 shrink-0 font-ui-mono text-[11px] text-(--ds-text-faint)">{statusLetter[file.status] ?? 'M'}</span>
                                <span className="min-w-0 truncate font-ui-mono text-[12px]">
                                    <span className="text-(--ds-text-muted)">{split(file.path)[0]}</span>
                                    <span className="text-(--ds-text)">{split(file.path)[1]}</span>
                                </span>
                                <span className="ml-auto shrink-0 text-(--ds-green) tabular-nums">+{file.additions}</span>
                                <span className="shrink-0 text-(--ds-red) tabular-nums">-{file.deletions}</span>
                            </button>
                            {open[file.path] ? (
                                <div className="overflow-x-auto pb-2 font-ui-mono text-[11.5px]/5">
                                    {!file.patch ? (
                                        <p className="px-4 py-1 font-ui text-[12px] text-(--ds-text-muted)">{trans('Too big or binary to show here.')}</p>
                                    ) : (
                                        <table className="w-full border-collapse">
                                            <tbody>
                                                {lines(file.patch).map((line, i) => (
                                                    <tr key={i} className={tone[line.kind]}>
                                                        <td className="w-10 pr-2 text-right align-top text-(--ds-text-faint) select-none">{line.n}</td>
                                                        <td className="w-4 align-top text-(--ds-text-faint) select-none">{mark[line.kind]}</td>
                                                        <td className="pr-4 whitespace-pre">{line.text}</td>
                                                    </tr>
                                                ))}
                                            </tbody>
                                        </table>
                                    )}
                                </div>
                            ) : null}
                        </section>
                    ))}
                </div>
            )}
        </div>
    );
}
