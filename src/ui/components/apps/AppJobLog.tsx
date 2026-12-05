/** resources/js/components/apps/AppJobLog.vue */
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import type { DeployJob } from '@/ui/components/apps/appTypes';
import { isFailed, isFinished, rowStatus, seconds, sendJson, shortSha, triggerLabel } from '@/ui/components/apps/appTypes';
import DashButton from '@/ui/components/dash/DashButton';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { describe, errorMessage } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { jobStatus } from '@/ui/lib/jobStatus';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import appsRoutes from '@/ui/routes/workspace/apps';
import jobsRoutes from '@/ui/routes/workspace/machines/jobs';

type Props = {
    /** v-model:open */
    open: boolean;
    onOpenChange?: (open: boolean) => void;
    workspaceSlug: string;
    machineId: number;
    service: string;
    jobId: string | null;
    canManage: boolean;
    /** Shown before the job loads, and for scheduled runs: the command. */
    title?: string;
    onFinished?: (job: DeployJob) => void;
};

export default function AppJobLog({ open, onOpenChange, workspaceSlug, machineId, service, jobId, canManage, title, onFinished }: Props) {
    const [job, setJobState] = useState<DeployJob | null>(null);
    const jobNow = useRef<DeployJob | null>(null);
    const setJob = (value: DeployJob | null) => {
        jobNow.current = value;
        setJobState(value);
    };
    const [error, setError] = useState<string | null>(null);
    const [stopping, setStopping] = useState(false);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const asked = useRef<string | null>(null);
    const logBox = useRef<HTMLDivElement>(null);
    const following = useRef(true);

    const jobUrl = (id: string): string =>
        onWorkspace(
            appsRoutes.job({
                workspace: workspaceSlug,
                machine: machineId,
                service,
                job: id,
            }),
        ).url;

    const finishedRef = useRef(onFinished);
    useEffect(() => {
        finishedRef.current = onFinished;
    });
    const finished = (value: DeployJob) => finishedRef.current?.(value);

    async function load(id: string): Promise<void> {
        clearTimeout(timer.current);
        try {
            const answer = await sendJson(jobUrl(id), 'GET');
            if (asked.current !== id) return;
            if (!answer.ok) {
                setError(describe(answer.status, answer.body));

                return;
            }
            const before = jobNow.current?.id === id ? jobNow.current.state : null;
            const fresh = answer.body as unknown as DeployJob;
            setJob(fresh);
            setError(null);
            if (!isFinished(fresh.state)) {
                timer.current = setTimeout(() => void load(id), 2000);
            } else if (before !== null && !isFinished(before)) {
                finished(fresh);
            }
        } catch (cause) {
            if (asked.current !== id) return;
            setError(errorMessage(cause));
            timer.current = setTimeout(() => void load(id), 4000);
        }
    }

    const start = useEffectEvent((isOpen: boolean, id: string | null) => {
        clearTimeout(timer.current);
        if (!isOpen || !id) {
            asked.current = null;

            return;
        }
        if (asked.current !== id) {
            setJob(null);
            setError(null);
            following.current = true;
        }
        asked.current = id;
        void load(id);
    });

    useEffect(() => {
        const t = setTimeout(() => start(open, jobId), 0);

        return () => clearTimeout(t);
    }, [open, jobId]);

    useEffect(
        () => () => {
            clearTimeout(timer.current);
            asked.current = null;
        },
        [],
    );

    const exec = job?.result !== null && !!job?.result;
    const badge = (() => {
        if (!job) return null;
        if (['queued', 'running'].includes(job.state)) {
            return {
                status: 'deploying' as const,
                label: jobStatus(job.state, job.phase, job.progress).label,
            };
        }

        return rowStatus(job);
    })();

    const heading = (() => {
        const current = job;
        if (!current) return title ?? trans('Deploy');
        if (exec) return title ?? trans('Scheduled run');
        const sha = shortSha(current.commit);
        if (current.kind === 'rollback') {
            return sha ? trans('Rollback to :sha', { sha }) : trans('Rollback');
        }
        if (current.image) return trans('Deploy of :image', { image: current.image });

        return sha ? trans('Deploy of :sha', { sha }) : trans('Deploy');
    })();

    const meta = (() => {
        const current = job;
        if (!current) return '';

        return [
            exec ? null : triggerLabel(current.trigger, current.kind),
            current.by,
            current.createdAt ? new Date(current.createdAt).toLocaleString() : null,
            current.durationSecs !== null ? seconds(current.durationSecs) : null,
            current.noCache ? trans('Built without cache') : null,
        ]
            .filter(Boolean)
            .join(' · ');
    })();

    const output = (() => {
        const current = job;
        if (!current) return [];
        const lines = [...(current.log ?? [])];
        const result = current.result ?? {};
        for (const key of ['stdout', 'stderr']) {
            const text = result[key];
            if (typeof text === 'string' && text.trim() !== '') {
                lines.push(...text.replace(/\n$/, '').split('\n'));
            }
        }
        const tail = current.error?.output_tail ?? [];
        for (const line of tail) {
            if (!lines.includes(line)) lines.push(line);
        }

        return lines;
    })();

    const exitCode = (() => {
        const code = job?.result?.exit_code;

        return typeof code === 'number' ? code : null;
    })();

    function onScroll(): void {
        const box = logBox.current;
        if (box) {
            following.current = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
        }
    }

    useLayoutEffect(() => {
        if (!following.current) return;
        if (logBox.current) logBox.current.scrollTop = logBox.current.scrollHeight;
    }, [output.length]);

    const canStop = canManage && !!job && (job.state === 'stale' || ['queued', 'running'].includes(job.state));

    async function stop(): Promise<void> {
        const current = job;
        if (!current || stopping) return;
        setStopping(true);
        try {
            const answer = await sendJson(
                onWorkspace(
                    jobsRoutes.abandon({
                        workspace: workspaceSlug,
                        machine: machineId,
                        job: current.id,
                    }),
                ).url,
                'POST',
            );
            if (!answer.ok) {
                setError(describe(answer.status, answer.body));

                return;
            }
            const was = jobNow.current?.id === current.id ? jobNow.current.state : null;
            await load(current.id);
            // load() already reports a job it saw finish.
            const reported = was !== null && !isFinished(was);
            if (!reported && jobNow.current && isFinished(jobNow.current.state)) {
                onFinished?.(jobNow.current);
            }
        } catch (cause) {
            setError(errorMessage(cause));
        } finally {
            setStopping(false);
        }
    }

    const [copied, setCopied] = useState(false);
    function copy(text: string): void {
        void navigator.clipboard.writeText(text).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
        });
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal flex max-h-[85svh] flex-col font-ui text-foreground sm:max-w-3xl">
                <DialogHeader className="min-w-0 pr-6">
                    <DialogTitle className="flex min-w-0 items-center gap-2.5">
                        <span className="truncate">{heading}</span>
                        {badge ? <StatusBadge status={badge.status} label={badge.label} /> : null}
                    </DialogTitle>
                    <DialogDescription className="truncate">{meta || trans('Loading…')}</DialogDescription>
                </DialogHeader>

                {job?.explanation && isFailed(job.state) ? (
                    <div className="flex flex-col gap-1 rounded-[10px] border-[0.5px] border-edge-tray-panel bg-surface-tray-panel px-3.5 py-3 text-[13px]/5">
                        <p className="text-fg-primary">{job.explanation.cause}</p>
                        <p className="text-fg-secondary">{job.explanation.fix}</p>
                        {job.explanation.command ? (
                            <div className="mt-1 flex min-w-0 items-center gap-2">
                                <code className="min-w-0 flex-1 truncate rounded-[6px] bg-surface-well px-2 py-1 font-ui-mono text-[12px]/4 text-fg-primary">{job.explanation.command}</code>
                                <DashButton size="sm" label={copied ? trans('Copied') : trans('Copy')} onClick={() => copy(job.explanation!.command!)} />
                            </div>
                        ) : null}
                    </div>
                ) : job?.message && isFailed(job.state) ? (
                    <p className="text-[13px]/5 text-fg-secondary">{job.message}</p>
                ) : job?.state === 'stale' ? (
                    <p className="text-[13px]/5 text-fg-secondary">{trans('The machine hasn’t said anything about this for longer than it’s allowed. Stop waiting to cancel it on the machine.')}</p>
                ) : null}

                <div
                    ref={logBox}
                    className="min-h-40 grow overflow-auto rounded-[10px] border-[0.5px] border-edge-tray-panel bg-surface-well px-3.5 py-3 font-ui-mono text-[12px]/5 whitespace-pre-wrap text-fg-secondary"
                    role="log"
                    aria-label={trans('Log')}
                    onScroll={onScroll}
                >
                    {output.length ? (
                        output.map((line, index) => (
                            <div key={index} className="break-all">
                                {line}
                            </div>
                        ))
                    ) : job ? (
                        <p className="text-fg-faint">{isFinished(job.state) ? trans('The machine sent no log for this one.') : trans('Waiting for the machine to start it…')}</p>
                    ) : !error ? (
                        <p className="text-fg-faint">{trans('Loading…')}</p>
                    ) : null}
                    {exitCode !== null ? <p className="mt-2 text-fg-faint">{trans('Exit code :code', { code: String(exitCode) })}</p> : null}
                </div>

                {error ? (
                    <p className="text-[13px]/5 text-status-down" role="alert">
                        {error}
                    </p>
                ) : null}

                <div className="flex items-center justify-end gap-2">
                    {canStop ? (
                        <DashButton
                            size="sm"
                            label={trans('Stop waiting')}
                            loading={stopping}
                            title={trans('ServerOS asks the machine to cancel it, and stops waiting for it.')}
                            onClick={() => void stop()}
                        />
                    ) : null}
                    <DashButton size="sm" label={trans('Close')} onClick={() => onOpenChange?.(false)} />
                </div>
            </DialogContent>
        </Dialog>
    );
}
