/** resources/js/components/apps/AppDeployStatus.vue */
import { CircleX } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import type { AppDeploy, DeployJob, DeployRow, SettingsKey } from '@/ui/components/apps/appTypes';
import { isFinished, redeployApp, sendJson, shortSha } from '@/ui/components/apps/appTypes';
import DashButton from '@/ui/components/dash/DashButton';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import { describe, errorMessage } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { jobStatus } from '@/ui/lib/jobStatus';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import appsRoutes from '@/ui/routes/workspace/apps';
import machinesRoutes from '@/ui/routes/workspace/machines';
import dockerRoutes from '@/ui/routes/workspace/machines/docker';
import jobsRoutes from '@/ui/routes/workspace/machines/jobs';

type Props = {
    deploy: AppDeploy;
    /** A deploy this page just started, followed even before the app says so. */
    started?: string | null;
    workspaceSlug: string;
    machineId: number;
    machineName: string;
    missing: boolean;
    canManage: boolean;
    online: boolean;
    onSettings?: (key: SettingsKey | null) => void;
    onLog?: (jobId: string) => void;
    onDeployed?: (jobId: string, deploy: AppDeploy) => void;
    onFinished?: (job: DeployJob) => void;
};

export default function AppDeployStatus({ deploy, started = null, workspaceSlug, machineId, machineName, missing, canManage, online, onSettings, onLog, onDeployed, onFinished }: Props) {
    const args = {
        workspace: workspaceSlug,
        machine: machineId,
        service: deploy.service,
    };

    /* Following the deploy the machine is working on, every 2 seconds. */
    const followed = useRef<string | null>(null);
    const [live, setLive] = useState<DeployJob | null>(null);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    const finishedRef = useRef(onFinished);
    useEffect(() => {
        finishedRef.current = onFinished;
    });
    const finished = (job: DeployJob) => finishedRef.current?.(job);
    const jobUrl = (id: string) => onWorkspace(appsRoutes.job({ ...args, job: id })).url;

    async function poll(id: string): Promise<void> {
        clearTimeout(timer.current);
        try {
            const answer = await sendJson(jobUrl(id), 'GET');
            if (followed.current !== id) return;
            if (answer.ok) {
                const job = answer.body as unknown as DeployJob;
                setLive(job);
                if (isFinished(job.state)) {
                    finished(job);

                    return;
                }
            }
        } catch {
            // Try again on the next tick.
        }
        if (followed.current === id) timer.current = setTimeout(() => void poll(id), 2000);
    }

    const follow = useEffectEvent((id: string) => {
        if (followed.current === id) return;
        followed.current = id;
        setLive(null);
        void poll(id);
    });

    const deployingId = deploy.deploying?.id;
    const startedBefore = useRef<string | null | undefined>(undefined);
    useEffect(() => {
        const before = startedBefore.current;
        startedBefore.current = started;
        const start = setTimeout(() => {
            if (started && started !== before) follow(started);
            else if (deployingId) follow(deployingId);
        }, 0);

        return () => clearTimeout(start);
    }, [deployingId, started]);

    useEffect(
        () => () => {
            clearTimeout(timer.current);
            followed.current = null;
        },
        [],
    );

    const running: DeployRow | DeployJob | null = (() => {
        if (live && !isFinished(live.state)) return live;
        if (deploy.deploying && (!live || live.id !== deploy.deploying.id)) {
            return deploy.deploying;
        }

        return null;
    })();

    const runningLabel = (() => {
        const row = running;
        if (!row) return '';
        if (row.state === 'stale') return trans('No answer');

        return jobStatus(row.state, row.phase, row.progress).label;
    })();

    const runningTitle = (() => {
        const row = running;
        if (!row) return '';
        const sha = shortSha(row.commit);
        if (row.kind === 'rollback') {
            return sha ? trans('Rolling back to :sha', { sha }) : trans('Rolling back');
        }
        if (row.image) return trans('Pulling :image', { image: row.image });
        if (sha && deploy.branch && row.trigger !== 'dashboard') {
            return trans('Deploying :sha from :branch', {
                sha,
                branch: deploy.branch,
            });
        }

        return sha ? trans('Deploying :sha', { sha }) : trans('Deploying');
    })();

    const runningMeta = (() => {
        const row = running;
        if (!row) return '';

        return [row.by ? trans('by :name', { name: row.by }) : null, row.createdAt ? timeAgo(row.createdAt) : null, row.noCache ? trans('without cache') : null].filter(Boolean).join(' · ');
    })();

    const tail = (live?.log ?? []).slice(-8);

    /* The last deploy failed. */
    const failure = running ? null : deploy.lastFailure;

    const settingsLabels: Record<string, string> = {
        health: trans('Change the health check'),
        port: trans('Change the port'),
        image: trans('Change the image'),
        start_command: trans('Change the start command'),
        release_command: trans('Change the release command'),
    };

    const failureTitle = (() => {
        if (failure?.kind === 'rollback') {
            return trans('The last rollback didn’t work');
        }

        return missing ? trans('The first deploy didn’t work') : trans('The last deploy didn’t work');
    })();

    const cause = failure?.explanation?.cause ?? failure?.message ?? trans('The machine didn’t say why.');
    const fix = failure?.explanation?.fix ?? failure?.nextStep ?? null;
    const keyLine = (() => {
        const line = failure?.keyLine;
        if (!line || line === cause || line === failure?.message) {
            return null;
        }

        return line;
    })();

    const [copied, setCopied] = useState(false);
    function copy(text: string): void {
        void navigator.clipboard.writeText(text).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
        });
    }

    const [redeploying, setRedeploying] = useState(false);

    async function deployAgain(): Promise<void> {
        if (redeploying) return;
        setRedeploying(true);
        const commit = deploy.commit;
        const body = deploy.source === 'git' && commit && /^[0-9a-f]{40}$/.test(commit) ? { commit } : {};
        try {
            const answer = await redeployApp(onWorkspace(appsRoutes.redeploy(args)).url, body);
            if (answer.ok) {
                onDeployed?.(answer.jobId, answer.deploy);
            } else {
                toast.error(describe(answer.status, answer.body));
            }
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setRedeploying(false);
        }
    }

    const [stopping, setStopping] = useState(false);
    async function stopWaiting(): Promise<void> {
        const row = running;
        if (!row || stopping) return;
        setStopping(true);
        try {
            const answer = await sendJson(
                onWorkspace(
                    jobsRoutes.abandon({
                        workspace: workspaceSlug,
                        machine: machineId,
                        job: row.id,
                    }),
                ).url,
                'POST',
            );
            if (!answer.ok) toast.error(describe(answer.status, answer.body));
            else void poll(row.id);
        } catch (cause) {
            toast.error(errorMessage(cause));
        } finally {
            setStopping(false);
        }
    }

    /* Docker missing on a newer daemon: install it from here. */
    const [dockerAsk, setDockerAsk] = useState(false);
    const [dockerJob, setDockerJob] = useState<{ id: string; finished: boolean } | null>(null);
    const dockerTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    useEffect(() => () => clearTimeout(dockerTimer.current), []);

    async function installDocker(): Promise<void> {
        setDockerAsk(false);
        const machineArgs = {
            workspace: workspaceSlug,
            machine: machineId,
        };
        try {
            const answer = await sendJson(onWorkspace(dockerRoutes.install(machineArgs)).url, 'POST', { confirm: true });
            if (!answer.ok || typeof answer.body.jobId !== 'string') {
                toast.error(describe(answer.status, answer.body));

                return;
            }
            const id = answer.body.jobId;
            setDockerJob({ id, finished: false });
            const toastId = toast.loading(
                trans('Installing Docker on :machine…', {
                    machine: machineName,
                }),
            );
            const check = async (): Promise<void> => {
                const state = await sendJson(onWorkspace(dockerRoutes.show({ ...machineArgs, job: id })).url, 'GET').catch(() => null);
                if (state?.ok && state.body.finished === true) {
                    setDockerJob({ id, finished: true });
                    if (state.body.installed === true) {
                        toast.success(trans('Docker is installed. Deploy again.'), {
                            id: toastId,
                        });
                    } else {
                        toast.error(typeof state.body.error === 'string' ? state.body.error : trans('Docker couldn’t be installed.'), { id: toastId });
                    }

                    return;
                }
                dockerTimer.current = setTimeout(() => void check(), 3000);
            };
            dockerTimer.current = setTimeout(() => void check(), 3000);
        } catch (cause) {
            toast.error(errorMessage(cause));
        }
    }

    const machineUrl = onWorkspace(
        machinesRoutes.show({
            workspace: workspaceSlug,
            machine: machineId,
        }),
    ).url;

    if (running) {
        return (
            <section className="dash-card flex flex-col gap-3 px-[18px] py-3.5" aria-live="polite">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                    <StatusBadge status={running.state === 'stale' ? 'pending' : 'deploying'} label={runningLabel} />
                    <p className="min-w-0 text-[13px]/5 font-medium text-fg-primary">{runningTitle}</p>
                    <span className="min-w-0 truncate text-[12px]/4 text-fg-muted">{runningMeta}</span>
                    <span className="grow" />
                    {canManage && running.state === 'stale' ? <DashButton size="sm" label={trans('Stop waiting')} loading={stopping} onClick={() => void stopWaiting()} /> : null}
                    <DashButton size="sm" label={trans('Full log')} onClick={() => onLog?.(running.id)} />
                </div>
                <div
                    className="rounded-[8px] border-[0.5px] border-edge-tray-panel bg-surface-well px-3 py-2 font-ui-mono text-[11.5px]/[18px] text-fg-secondary"
                    role="log"
                    aria-label={trans('Latest log lines')}
                >
                    {tail.length ? (
                        tail.map((line, index) => (
                            <div key={`${live?.log.length}-${index}`} className="truncate">
                                {line}
                            </div>
                        ))
                    ) : (
                        <p className="text-fg-faint">
                            {running.state === 'queued'
                                ? trans('Waiting for :machine to pick it up…', {
                                      machine: machineName,
                                  })
                                : trans('Waiting for the first log lines…')}
                        </p>
                    )}
                </div>
            </section>
        );
    }

    if (failure) {
        const explanation = failure.explanation;

        return (
            <section className="dash-card flex flex-col gap-3 border-[color-mix(in_srgb,var(--dash-down)_35%,transparent)]! px-[18px] py-3.5">
                <div className="flex items-start gap-3">
                    <CircleX className="mt-0.5 size-4 shrink-0 text-(--dash-down)" strokeWidth={2.2} aria-hidden="true" />
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                        <p className="text-[13px]/5 font-medium text-fg-primary">
                            {failureTitle}{' '}
                            {failure.at ? (
                                <span className="font-normal text-fg-muted" title={new Date(failure.at).toLocaleString()} suppressHydrationWarning>
                                    · {timeAgo(failure.at)}
                                </span>
                            ) : null}
                        </p>
                        <p className="text-[13px]/5 text-fg-secondary">{cause}</p>
                        {fix ? <p className="text-[13px]/5 text-fg-secondary">{fix}</p> : null}
                        {keyLine ? (
                            <p className="truncate font-ui-mono text-[12px]/5 text-fg-muted" title={keyLine}>
                                {keyLine}
                            </p>
                        ) : null}
                        {explanation?.command ? (
                            <div className="mt-1 flex min-w-0 items-center gap-2">
                                <code className="min-w-0 flex-1 truncate rounded-[6px] bg-surface-well px-2 py-1 font-ui-mono text-[12px]/4 text-fg-primary">{explanation.command}</code>
                                <DashButton size="sm" label={copied ? trans('Copied') : trans('Copy')} onClick={() => copy(explanation.command!)} />
                            </div>
                        ) : null}
                    </div>
                </div>

                {dockerAsk ? (
                    <div className="flex flex-wrap items-center gap-2 pl-7 text-[13px]/5 text-fg-secondary">
                        <span className="grow">
                            {trans('Install Docker on :machine? It takes a few minutes.', {
                                machine: machineName,
                            })}
                        </span>
                        <DashButton size="sm" label={trans('Cancel')} onClick={() => setDockerAsk(false)} />
                        <DashButton size="sm" variant="primary" label={trans('Install Docker')} onClick={() => void installDocker()} />
                    </div>
                ) : (
                    <div className="flex flex-wrap items-center gap-2 pl-7">
                        {canManage ? (
                            <>
                                {explanation?.settings ? (
                                    <DashButton size="sm" label={settingsLabels[explanation.settings]} onClick={() => onSettings?.(explanation.settings ?? null)} />
                                ) : !explanation?.docker && !explanation?.cleanup ? (
                                    <DashButton size="sm" label={trans('Check the build settings')} onClick={() => onSettings?.(null)} />
                                ) : null}
                                {explanation?.docker ? (
                                    <DashButton
                                        size="sm"
                                        label={dockerJob && !dockerJob.finished ? trans('Installing Docker…') : trans('Install Docker')}
                                        disabled={!online || (!!dockerJob && !dockerJob.finished)}
                                        onClick={() => setDockerAsk(true)}
                                    />
                                ) : null}
                                {explanation?.cleanup ? <DashButton size="sm" label={trans('Free up disk space')} href={machineUrl} /> : null}
                            </>
                        ) : null}
                        <DashButton size="sm" label={trans('Full log')} onClick={() => onLog?.(failure.jobId)} />
                        <span className="grow" />
                        {!online ? <span className="text-[12px]/4 text-fg-muted">{trans(':machine is offline.', { machine: machineName })}</span> : null}
                        {canManage && deploy.can.redeploy ? <DashButton size="sm" variant="primary" label={trans('Deploy again')} loading={redeploying} disabled={!online} onClick={() => void deployAgain()} /> : null}
                    </div>
                )}
            </section>
        );
    }

    if (deploy.proxyNote) {
        return (
            <section className="dash-card flex flex-col gap-1 px-[18px] py-3.5">
                <p className="text-[13px]/5 font-medium text-fg-primary">{trans('The app is running')}</p>
                <p className="text-[13px]/5 text-fg-secondary">{deploy.proxyNote}</p>
            </section>
        );
    }

    return null;
}
