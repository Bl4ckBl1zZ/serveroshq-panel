/** resources/js/components/machines/JobLogDialog.vue */
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import InputError from '@/ui/components/InputError';
import JobStatusBadge from '@/ui/components/machines/JobStatusBadge';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import AppButton from '@/ui/components/workspace/AppButton';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import { appButtonClasses } from '@/ui/lib/appButton';
import { describe, errorMessage, jobReason } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import agentsRoutes from '@/ui/routes/workspace/agents';

export type DaemonJob = {
    id: string;
    kind: string;
    service: string | null;
    command?: string | null;
    state: string;
    phase: string | null;
    progress: number | null;
    /** Null until the log dialog asks for it. A console command includes its output. */
    log: string[] | null;
    result: Record<string, unknown> | null;
    error: {
        phase?: string;
        message?: string;
        next_step?: string;
        output_tail?: string[];
    } | null;
    explanation?: {
        cause: string;
        fix: string;
        command?: string;
        alternative?: string;
        install?: { label: string; packages: string[] };
    } | null;
    createdAt: string | null;
    updatedAt: string | null;
    retryable: boolean;
    stale: boolean;
};

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

export default function JobLogDialog({
    job,
    machineId,
    canManage,
    open = false,
    onOpenChange,
    onRetried,
    onChanged,
    onOpenLibrary,
}: {
    job: DaemonJob | null;
    machineId: number;
    canManage: boolean;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    onRetried?: (jobId: string) => void;
    onChanged?: () => void;
    onOpenLibrary?: () => void;
}) {
    // Agents can pick up a failed job with its log, when they're turned on.
    const agentsPage = usePage<{
        agentsPreview?: boolean;
        workspace: { slug: string };
    }>();
    const agentsPreview = agentsPage.props.agentsPreview === true;

    function fixWithAgentUrl(jobId: string): string {
        return onWorkspace(
            agentsRoutes.index(agentsPage.props.workspace.slug, {
                query: { from: `job:${jobId}` },
            }),
        ).url;
    }

    const [copiedInstall, setCopiedInstall] = useState(false);
    function copyInstall(): void {
        const command = job?.explanation?.command;
        if (!command) return;
        void navigator.clipboard.writeText(command).then(() => {
            setCopiedInstall(true);
            window.setTimeout(() => setCopiedInstall(false), 1500);
        });
    }

    const active = job?.state === 'queued' || job?.state === 'running';
    const failed = ['failed', 'refused', 'timed_out', 'cancelled'].includes(job?.state ?? '');

    const canRetry = canManage && !!job?.retryable && (!active || job.stale);
    const canStopWaiting = canManage && active && !!job?.stale;
    const retryLabel = job?.state === 'succeeded' ? trans('Redeploy') : trans('Retry deploy');

    const started = job?.createdAt ? new Date(job.createdAt).toLocaleString() : null;

    const logBox = useRef<HTMLDivElement>(null);
    const following = useRef(true);
    const [fetchedLog, setFetchedLog] = useState<{ id: string; lines: string[] } | null>(null);
    const logPoll = useRef<ReturnType<typeof setInterval> | undefined>(undefined);

    // The latest job and open state, for the poll's awaits.
    const latest = useRef({ job, open });
    useEffect(() => {
        latest.current = { job, open };
    });

    const lines = fetchedLog && fetchedLog.id === job?.id ? fetchedLog.lines : (job?.log ?? []);
    const waitingForLog = job != null && job.log == null && fetchedLog?.id !== job.id;

    function onLogScroll(): void {
        const box = logBox.current;

        if (box) {
            following.current = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
        }
    }

    async function loadLog(): Promise<void> {
        const id = latest.current.job?.id;
        if (!latest.current.open || !id || latest.current.job?.log != null) return;

        try {
            const response = await fetch(workspacePath(`/machines/${machineId}/jobs/${id}`), {
                credentials: 'same-origin',
                headers: { Accept: 'application/json' },
            });
            if (!response.ok || latest.current.job?.id !== id) return;
            const body = (await response.json()) as { log?: unknown };
            setFetchedLog({
                id,
                lines: Array.isArray(body.log) ? body.log.filter((line): line is string => typeof line === 'string') : [],
            });
        } catch {
            // The next poll tries again. The rest of the job is already on the page.
        }
    }

    function stopLogPoll(): void {
        clearInterval(logPoll.current);
        logPoll.current = undefined;
    }

    const syncLogPoll = useEffectEvent(() => {
        stopLogPoll();
        if (!open || job?.log != null) return;
        void loadLog();
        if (active) logPoll.current = setInterval(() => void loadLog(), 1500);
    });

    // Vue: watch([open, job.id, active], syncLogPoll) (not on mount) + onBeforeUnmount(stopLogPoll).
    const first = useRef(true);
    useEffect(() => {
        if (first.current) {
            first.current = false;
            return;
        }
        syncLogPoll();
    }, [open, job?.id, active]);
    useEffect(() => stopLogPoll, []);

    // Vue: watch(lines.length, ..., { immediate: true }).
    useEffect(() => {
        if (following.current && logBox.current) {
            logBox.current.scrollTop = logBox.current.scrollHeight;
        }
    }, [lines.length]);

    const [busy, setBusy] = useState<'retry' | 'stop' | null>(null);
    const [error, setError] = useState<string | null>(null);

    useWatch(open, (isOpen) => {
        if (isOpen) {
            following.current = true;
            setError(null);
            requestAnimationFrame(() => {
                if (logBox.current) {
                    logBox.current.scrollTop = logBox.current.scrollHeight;
                }
            });
        }
    });

    async function post(action: 'retry' | 'abandon'): Promise<string | null> {
        const response = await fetch(workspacePath(`/machines/${machineId}/jobs/${job?.id}/${action}`), {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
                Accept: 'application/json',
                'X-CSRF-TOKEN': csrf(),
            },
        });
        const body = await response.json().catch(() => ({}));

        if (!response.ok) {
            setError(describe(response.status, body));

            return null;
        }

        return body.jobId ?? null;
    }

    async function retry(): Promise<void> {
        if (!canRetry || busy) {
            return;
        }

        setBusy('retry');
        setError(null);

        try {
            const jobId = await post('retry');

            if (jobId) {
                onRetried?.(jobId);
            }
        } catch (cause) {
            setError(errorMessage(cause));
        } finally {
            setBusy(null);
        }
    }

    const [installing, setInstalling] = useState<'installing' | 'retrying' | null>(null);

    async function installAndRetry(): Promise<void> {
        const install = job?.explanation?.install;
        if (!install || installing || busy) {
            return;
        }

        setInstalling('installing');
        setError(null);

        try {
            const response = await fetch(workspacePath(`/machines/${machineId}/updates`), {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-TOKEN': csrf(),
                },
                body: JSON.stringify({
                    security_only: false,
                    packages: install.packages,
                }),
            });
            const body = await response.json().catch(() => ({}));
            if (!response.ok || !body.jobId) {
                setError(describe(response.status, body));

                return;
            }

            let installed = false;
            for (let checks = 0; checks < 300; checks++) {
                await new Promise((resolve) => window.setTimeout(resolve, 2000));
                const status = await fetch(workspacePath(`/machines/${machineId}/updates/${body.jobId}`), {
                    credentials: 'same-origin',
                    headers: { Accept: 'application/json' },
                })
                    .then((r) => (r.ok ? r.json() : null))
                    .catch(() => null);

                if (status?.state === 'succeeded') {
                    installed = true;
                    break;
                }
                if (['failed', 'refused', 'timed_out', 'cancelled', 'stale'].includes(status?.state)) {
                    setError(
                        status?.error?.message
                            ? trans('The install didn’t work: :message', {
                                  message: jobReason(status.error, ''),
                              })
                            : trans('The install didn’t work. Try the command above on the machine instead.'),
                    );

                    return;
                }
            }

            if (!installed) {
                setError(trans('The install is still running, or its status couldn’t be read. Retry the deploy once it finishes.'));

                return;
            }

            setInstalling('retrying');
            const jobId = await post('retry');
            if (jobId) {
                onRetried?.(jobId);
            }
        } catch (cause) {
            setError(errorMessage(cause));
        } finally {
            setInstalling(null);
        }
    }

    async function stopWaiting(): Promise<void> {
        if (!canStopWaiting || busy) {
            return;
        }

        setBusy('stop');
        setError(null);

        try {
            if (await post('abandon')) {
                onChanged?.();
            }
        } catch (cause) {
            setError(errorMessage(cause));
        } finally {
            setBusy(null);
        }
    }

    return (
        <Dialog open={open} onOpenChange={(value) => onOpenChange?.(value)}>
            {job ? (
                <DialogContent
                    className="workspace-panel ds-modal top-[10%] translate-y-0 gap-0 overflow-hidden p-0 font-ui text-(--ds-text) sm:max-w-2xl"
                    showCloseButton={false}
                >
                    <div className="flex h-12 items-center gap-2.5 border-b border-(--ds-border) px-4">
                        <DialogTitle className="truncate text-sm font-medium">{job.service ?? trans('Deploy')}</DialogTitle>
                        <JobStatusBadge state={job.state} phase={job.phase} progress={job.progress} />
                        {started ? (
                            <span className="ml-auto hidden text-xs text-(--ds-text-faint) sm:inline" suppressHydrationWarning>
                                {started}
                            </span>
                        ) : null}
                        <kbd
                            className={cn('rounded-[5px] border border-(--ds-border-hover) px-1.25 py-px text-[11px]/3.5 text-(--ds-text-muted)', 'ml-auto sm:ml-0')}
                            aria-hidden="true"
                        >
                            Esc
                        </kbd>
                    </div>
                    <DialogDescription className="sr-only">
                        {' ' + trans('The deploy’s log, its error if it failed, and actions to retry it.') + ' '}
                    </DialogDescription>

                    <div className="flex max-h-[70vh] flex-col gap-4 overflow-y-auto p-4">
                        {active && job.progress !== null ? (
                            <div
                                className="h-1 overflow-hidden rounded-full bg-(--ds-hover)"
                                role="progressbar"
                                aria-valuenow={job.progress}
                                aria-valuemin={0}
                                aria-valuemax={100}
                            >
                                <div className="h-full rounded-full bg-(--ds-amber) transition-[width] duration-500 ease-out" style={{ width: `${job.progress}%` }} />
                            </div>
                        ) : null}

                        {active && job.stale ? (
                            <p className="text-[13px]/5 text-(--ds-text-secondary)">
                                {' ' + trans('No news from the daemon for over 10 minutes. It may have restarted, or never received this job.') + ' '}
                                {job.retryable ? ' ' + trans('You can retry it, or stop waiting.') + ' ' : trans('You can stop waiting on it.')}
                            </p>
                        ) : null}

                        <div
                            ref={logBox}
                            className="max-h-[45vh] min-h-32 overflow-y-auto rounded-[10px] border border-(--ds-border) bg-(--ds-code) py-2.5 font-ui-mono text-xs/5"
                            role="log"
                            aria-label={trans('Deploy log')}
                            aria-live="polite"
                            onScroll={onLogScroll}
                        >
                            {lines.length === 0 ? (
                                <p className="px-3.5 text-(--ds-text-faint)">
                                    {active || waitingForLog ? trans('Waiting for the daemon to start…') : trans('This job didn’t log anything.')}
                                </p>
                            ) : null}
                            {lines.map((line, index) => (
                                <div key={index} className="flex gap-3 px-3.5 hover:bg-white/3">
                                    <span className="w-6 shrink-0 text-right text-(--ds-text-faint) select-none">{index + 1}</span>
                                    <span className="min-w-0 break-words whitespace-pre-wrap text-(--ds-text-secondary)">{line}</span>
                                </div>
                            ))}
                        </div>

                        {job.error ? (
                            <div className="flex flex-col gap-2 rounded-[10px] border border-(--ds-border) bg-(--ds-field)/50 p-3.5">
                                <p className="text-[13px]/5 font-medium text-(--ds-red)">
                                    {job.explanation?.cause ?? job.error.message ?? (job.kind === 'deploy' ? trans('The deploy failed.') : trans('That didn’t finish.'))}
                                </p>
                                {job.explanation ? (
                                    <div className="flex flex-col gap-2 text-[13px]/5 text-(--ds-text-secondary)">
                                        <p>{job.explanation.fix}</p>
                                        {job.explanation.install && canManage ? (
                                            <div className="flex items-center gap-2">
                                                <SubmitButton
                                                    type="button"
                                                    size="sm"
                                                    label={trans(':label and retry', { label: String(job.explanation.install.label) })}
                                                    busyLabel={installing === 'retrying' ? trans('Retrying the deploy…') : trans('Installing…')}
                                                    processing={installing !== null}
                                                    onClick={() => void installAndRetry()}
                                                />
                                                {installing === 'installing' ? (
                                                    <span className="text-xs/4 text-(--ds-text-muted)">{' ' + trans('Usually a minute or two.') + ' '}</span>
                                                ) : null}
                                            </div>
                                        ) : null}
                                        {job.explanation.command ? (
                                            <div className="flex items-center gap-2 rounded-lg bg-(--ds-code) py-1.5 pr-1.5 pl-3">
                                                <code className="min-w-0 grow truncate font-ui-mono text-xs text-(--ds-text)">{job.explanation.command}</code>
                                                <AppButton size="sm" onClick={copyInstall}>
                                                    {copiedInstall ? trans('Copied') : trans('Copy')}
                                                </AppButton>
                                            </div>
                                        ) : null}
                                        {job.explanation.alternative ? <p className="text-xs/4 text-(--ds-text-muted)">{job.explanation.alternative}</p> : null}
                                        {job.error.message ? <p className="font-ui-mono text-[11px]/4.5 text-(--ds-text-muted)">{job.error.message}</p> : null}
                                    </div>
                                ) : job.error.next_step ? (
                                    <p className="text-[13px]/5 text-(--ds-text-secondary)">{job.error.next_step}</p>
                                ) : null}
                                {job.error.output_tail?.length ? (
                                    <pre className="max-h-48 overflow-auto rounded-lg bg-(--ds-code) px-3 py-2 font-ui-mono text-[11px]/4.5 whitespace-pre-wrap text-(--ds-text-muted)">
                                        {job.error.output_tail.join('\n')}
                                    </pre>
                                ) : null}
                            </div>
                        ) : null}

                        {job.state === 'succeeded' && job.result ? (
                            <p className="text-[13px]/5 text-(--ds-text-muted)">
                                {' ' + trans('Running as')} <span className="font-ui-mono text-(--ds-text)">{String(job.result.container ?? '')}</span>
                                {job.result.port ? (
                                    <>
                                        {' ' + trans('on port')} <span className="font-ui-mono text-(--ds-text)">{String(job.result.port)}</span>
                                    </>
                                ) : null}
                            </p>
                        ) : null}

                        {failed && !job.retryable && canManage ? (
                            <p className="text-[13px]/5 text-(--ds-text-muted)">
                                {' ' + trans('This deploy was sent before ServerOS kept deploy settings, so it can’t be retried from here.')}{' '}
                                <button
                                    type="button"
                                    className="cursor-pointer font-medium text-(--ds-blue) hover:underline hover:underline-offset-4"
                                    onClick={() => onOpenLibrary?.()}
                                >
                                    {' ' + trans('Deploy it again from the library') + ' '}
                                </button>
                            </p>
                        ) : null}

                        <InputError message={error ?? undefined} />
                    </div>

                    <form
                        className="flex items-center justify-end gap-2 border-t border-(--ds-border) px-4 py-3"
                        onSubmit={(e) => {
                            e.preventDefault();
                            void retry();
                        }}
                    >
                        <span className="mr-auto hidden font-ui-mono text-[11px] text-(--ds-text-faint) sm:inline" title={job.id}>
                            {job.id.slice(0, 8)}
                        </span>
                        {canStopWaiting ? (
                            <AppButton size="sm" variant="quiet" disabled={busy !== null} onClick={() => void stopWaiting()}>
                                {busy === 'stop' ? trans('Stopping…') : trans('Stop waiting')}
                            </AppButton>
                        ) : null}
                        {failed && canManage && agentsPreview ? (
                            <a href={fixWithAgentUrl(job.id)} className={appButtonClasses('secondary', 'sm')}>
                                {trans('Fix with an agent')}
                            </a>
                        ) : null}
                        <AppButton size="sm" variant="quiet" onClick={() => onOpenChange?.(false)}>
                            {' ' + trans('Close') + ' '}
                        </AppButton>
                        {canRetry ? <SubmitButton label={retryLabel} busyLabel={trans('Queuing…')} processing={busy === 'retry'} disabled={busy === 'stop'} /> : null}
                    </form>
                </DialogContent>
            ) : null}
        </Dialog>
    );
}
