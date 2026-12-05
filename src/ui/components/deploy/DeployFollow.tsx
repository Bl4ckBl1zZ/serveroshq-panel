/** resources/js/components/deploy/DeployFollow.vue */
import { Check } from 'lucide-react';
import { useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { Ref } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import JobStatusBadge from '@/ui/components/machines/JobStatusBadge';
import { describe, errorMessage } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { SolarCopy as Copy } from '@/ui/lib/solarIcons';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import appsRoutes from '@/ui/routes/workspace/apps';
import jobsRoutes from '@/ui/routes/workspace/machines/jobs';
import DockerInstall, { pollGivesUp } from './DockerInstall';
import { iconButton } from './styles';

export type Explanation = {
    cause: string;
    fix: string;
    command?: string;
    alternative?: string;
    docker?: true;
    cleanup?: true;
    settings?: 'health' | 'port' | 'image' | 'start_command' | 'release_command';
};

export type FollowedJob = {
    id: string;
    state: string;
    phase: string | null;
    progress: number | null;
    commit: string | null;
    image: string | null;
    message: string | null;
    retryable: boolean;
    createdAt: string | null;
    finishedAt: string | null;
    durationSecs: number | null;
    log: string[];
    error: { message?: string; next_step?: string } | null;
    explanation: Explanation | null;
};

export type DeployFollowHandle = { finished: boolean; failed: boolean };

const FINISHED = ['succeeded', 'failed', 'timed_out', 'cancelled', 'refused'];

function isFinished(job: FollowedJob | null): boolean {
    return job ? FINISHED.includes(job.state) : false;
}

function took(seconds: number): string {
    const minutes = Math.floor(seconds / 60);

    return minutes > 0 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

export default function DeployFollow({
    machineId,
    machineName,
    service,
    jobId,
    url = null,
    onUpdate,
    onRetried,
    ref,
}: {
    machineId: number;
    machineName: string;
    service: string;
    jobId: string;
    /** Where it answers once it's live. */
    url?: string | null;
    onUpdate?: (job: FollowedJob) => void;
    onRetried?: (jobId: string) => void;
    ref?: Ref<DeployFollowHandle>;
}) {
    const page = usePage<{ workspace: { slug: string } }>();
    const workspaceSlug = page.props.workspace.slug;
    const [job, setJob] = useState<FollowedJob | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);

    // Another job to follow: forget the last one's state straight away.
    const [following, setFollowing] = useState(jobId);
    if (following !== jobId) {
        setFollowing(jobId);
        setJob(null);
    }

    // The latest callbacks, so the polling loop never calls a stale one.
    const callbacks = useRef({ onUpdate, onRetried });
    useEffect(() => {
        callbacks.current = { onUpdate, onRetried };
    });

    const finished = isFinished(job);
    const failed = finished && job?.state !== 'succeeded';

    useImperativeHandle(ref, () => ({ finished, failed }), [finished, failed]);

    useEffect(() => {
        let alive = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let current: FollowedJob | null = null;

        async function load(): Promise<void> {
            try {
                const response = await fetch(
                    onWorkspace(
                        appsRoutes.job({
                            workspace: workspaceSlug,
                            machine: machineId,
                            service,
                            job: jobId,
                        }),
                    ).url,
                    {
                        credentials: 'same-origin',
                        headers: { Accept: 'application/json' },
                    },
                );
                if (!alive) return;
                const body = await response.json().catch(() => ({}));
                if (!alive) return;
                if (response.ok) {
                    current = body as FollowedJob;
                    setJob(current);
                    setLoadError(null);
                    callbacks.current.onUpdate?.(current);
                } else {
                    setLoadError(describe(response.status, body));
                    if (pollGivesUp(response.status)) return;
                }
            } catch (cause) {
                if (alive) setLoadError(errorMessage(cause));
            }
            if (alive && !isFinished(current)) {
                timer = setTimeout(load, 2000);
            }
        }

        void load();

        return () => {
            alive = false;
            clearTimeout(timer);
        };
    }, [jobId, machineId, service, workspaceSlug]);

    const logBox = useRef<HTMLDivElement | null>(null);
    const stuck = useRef(true);

    function onLogScroll(): void {
        const box = logBox.current;
        if (box) stuck.current = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
    }

    useWatch(job?.log.length, () => {
        if (!stuck.current) return;
        if (logBox.current) logBox.current.scrollTop = logBox.current.scrollHeight;
    });

    const settingNames: Record<NonNullable<Explanation['settings']>, string> = {
        health: trans('health check'),
        port: trans('port'),
        image: trans('image'),
        start_command: trans('start command'),
        release_command: trans('command before it goes live'),
    };

    const [copied, setCopied] = useState(false);

    async function copyCommand(command: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(command);
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
        } catch {
            // Nothing to do: the command stays selectable.
        }
    }

    const [retrying, setRetrying] = useState(false);
    const [retryError, setRetryError] = useState<string | null>(null);

    async function retry(): Promise<void> {
        if (!job || retrying) return;
        setRetrying(true);
        setRetryError(null);
        try {
            const response = await fetch(
                onWorkspace(
                    jobsRoutes.retry({
                        workspace: workspaceSlug,
                        machine: machineId,
                        job: job.id,
                    }),
                ).url,
                {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: {
                        Accept: 'application/json',
                        'X-CSRF-TOKEN': document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '',
                    },
                },
            );
            const body = await response.json().catch(() => ({}));
            if (response.ok && body.jobId) {
                callbacks.current.onRetried?.(body.jobId);
            } else {
                setRetryError(describe(response.status, body));
            }
        } catch (cause) {
            setRetryError(errorMessage(cause));
        } finally {
            setRetrying(false);
        }
    }

    return (
        <div className="flex flex-col gap-3 text-[13px]/5">
            <div className="flex flex-wrap items-center gap-2.5">
                {job ? (
                    <JobStatusBadge state={job.state} phase={job.phase} progress={job.progress} />
                ) : (
                    <span className="text-fg-muted">{trans('Asking :machine…', { machine: machineName })}</span>
                )}
                {job?.commit ? (
                    <span className="font-ui-mono text-[12px] text-fg-muted">{job.commit.slice(0, 7)}</span>
                ) : job?.image ? (
                    <span className="truncate font-ui-mono text-[12px] text-fg-muted">{job.image}</span>
                ) : null}
                {job?.durationSecs !== null && job?.durationSecs !== undefined ? (
                    <span className="ml-auto text-[12px] text-fg-faint tabular-nums">{took(job.durationSecs)}</span>
                ) : null}
            </div>

            {job && !finished && job.progress !== null ? (
                <div
                    className="h-1 overflow-hidden rounded-full bg-black/6 dark:bg-white/8"
                    role="progressbar"
                    aria-valuenow={job.progress}
                    aria-valuemin={0}
                    aria-valuemax={100}
                >
                    <div className="h-full rounded-full bg-dash-blue transition-[width] duration-500 ease-out" style={{ width: `${job.progress}%` }} />
                </div>
            ) : null}

            {job?.state === 'stale' ? (
                <p className="text-fg-secondary">
                    {trans('No news from :machine for a while. It may have restarted, or never got this deploy. Its page has the latest.', {
                        machine: machineName,
                    })}
                </p>
            ) : null}

            {/* Live */}
            {job?.state === 'succeeded' ? (
                <div className="flex flex-col gap-1 rounded-[10px] border-[0.5px] border-status-live/30 bg-status-live/8 px-3.5 py-3">
                    <p className="font-medium text-fg-primary">{trans(':service is live.', { service })}</p>
                    {url ? (
                        <p className="text-fg-secondary">
                            {trans('It answers at') + ' '}
                            <a
                                href={url}
                                target="_blank"
                                rel="noopener"
                                className="font-ui-mono text-[12.5px] text-dash-blue hover:underline hover:underline-offset-4"
                            >
                                {url.replace(/^https?:\/\//, '')}
                            </a>
                        </p>
                    ) : null}
                </div>
            ) : null}

            {/* Failed: what went wrong, in plain words */}
            {failed && job ? (
                <div className="flex flex-col gap-2 rounded-[10px] border-[0.5px] border-status-down/30 bg-status-down/6 px-3.5 py-3">
                    <p className="font-medium text-status-down">
                        {job.explanation?.cause ??
                            job.message ??
                            (job.state === 'cancelled' ? trans('The deploy was stopped.') : trans('The deploy didn’t finish.'))}
                    </p>
                    {job.explanation ? (
                        <>
                            <p className="text-fg-secondary">{job.explanation.fix}</p>
                            {job.explanation.command ? (
                                <div className="dash-field h-auto! py-1 pr-1">
                                    <code className="min-w-0 flex-1 truncate font-ui-mono text-[12px]/5 text-fg-primary select-all">
                                        {job.explanation.command}
                                    </code>
                                    <button
                                        type="button"
                                        className={iconButton}
                                        aria-label={trans('Copy the command')}
                                        onClick={() => void copyCommand(job.explanation!.command!)}
                                    >
                                        {copied ? (
                                            <Check className="mi-pop size-3.5 text-status-live" strokeWidth={2.25} />
                                        ) : (
                                            <Copy className="mi-copy size-3.5" strokeWidth={1.75} />
                                        )}
                                    </button>
                                </div>
                            ) : null}
                            {job.explanation.alternative ? <p className="text-[12px]/4 text-fg-muted">{job.explanation.alternative}</p> : null}
                            {job.explanation.settings ? (
                                <p className="text-[12px]/4 text-fg-muted">
                                    {trans('Change its :setting on its page, then deploy again.', {
                                        setting: settingNames[job.explanation.settings],
                                    })}
                                </p>
                            ) : null}
                            {job.message && job.message !== job.explanation.cause ? (
                                <p className="font-ui-mono text-[11.5px]/4 break-words text-fg-muted">{job.message}</p>
                            ) : null}
                        </>
                    ) : job.error?.next_step ? (
                        <p className="text-fg-secondary">{job.error.next_step}</p>
                    ) : null}
                    {job.explanation?.docker ? <DockerInstall machineId={machineId} machineName={machineName} onInstalled={() => void retry()} /> : null}
                    {job.retryable && !job.explanation?.docker ? (
                        <div className="flex items-center gap-2">
                            <DashButton size="sm" loading={retrying} label={retrying ? trans('Queuing…') : trans('Try again')} onClick={() => void retry()} />
                        </div>
                    ) : null}
                    {retryError ? <p className="text-[12px]/4 text-status-down">{retryError}</p> : null}
                </div>
            ) : null}

            {loadError ? (
                <p className="text-[12px]/4 text-status-down" role="alert">
                    {loadError}
                </p>
            ) : null}

            <div
                ref={logBox}
                className="max-h-[300px] min-h-28 overflow-y-auto rounded-[10px] border-[0.5px] border-[#e2e2e2] bg-[#fafafa] py-2.5 font-ui-mono text-[11.5px]/5 dark:border-[#2a2a2a] dark:bg-[#101010]"
                role="log"
                aria-label={trans('Deploy log')}
                aria-live="polite"
                onScroll={onLogScroll}
            >
                {!job || job.log.length === 0 ? (
                    <p className="px-3.5 text-fg-faint">
                        {finished
                            ? trans('This deploy didn’t log anything.')
                            : trans('Waiting for :machine to start…', {
                                  machine: machineName,
                              })}
                    </p>
                ) : null}
                {(job?.log ?? []).map((line, index) => (
                    <div key={index} className="flex gap-3 px-3.5 hover:bg-black/3 dark:hover:bg-white/3">
                        <span className="w-7 shrink-0 text-right text-fg-faint select-none">{index + 1}</span>
                        <span className="min-w-0 break-words whitespace-pre-wrap text-fg-secondary">{line}</span>
                    </div>
                ))}
            </div>
        </div>
    );
}
