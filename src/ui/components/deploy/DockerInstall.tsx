/** resources/js/components/deploy/DockerInstall.vue */
import { LoaderCircle } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import { describe, errorMessage } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { usePage } from '@/ui/lib/inertia';
import { SolarCircleAlert as CircleAlert, SolarCircleCheck as CircleCheck } from '@/ui/lib/solarIcons';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import dockerRoutes from '@/ui/routes/workspace/machines/docker';

type Install = {
    jobId: string;
    state: string;
    finished: boolean;
    error: string | null;
    version: string | null;
    installed: boolean;
    log: string[];
};

/** A job poll that got this status won't do better by asking again: gone, forbidden or signed out. */
export function pollGivesUp(status: number): boolean {
    return status >= 400 && status < 500 && status !== 429;
}

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

export default function DockerInstall({
    machineId,
    machineName,
    message = null,
    onInstalled,
}: {
    machineId: number;
    machineName: string;
    /** What the deploy said, when it was turned down for it. */
    message?: string | null;
    onInstalled?: () => void;
}) {
    const page = usePage<{ workspace: { slug: string } }>();
    const [phase, setPhase] = useState<'idle' | 'confirm' | 'installing' | 'done' | 'failed'>('idle');
    const [job, setJob] = useState<Install | null>(null);
    const [failure, setFailure] = useState<string | null>(null);
    const alive = useRef(true);
    const installed = useRef(onInstalled);

    useEffect(() => {
        installed.current = onInstalled;
    });

    useEffect(() => {
        alive.current = true;

        return () => {
            alive.current = false;
        };
    }, []);

    async function install(): Promise<void> {
        setPhase('installing');
        setFailure(null);
        const args = { workspace: page.props.workspace.slug, machine: machineId };

        try {
            const response = await fetch(onWorkspace(dockerRoutes.install(args)).url, {
                method: 'POST',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-TOKEN': csrf(),
                },
                body: JSON.stringify({ confirm: true }),
            });
            const body = await response.json().catch(() => ({}));
            if (!response.ok) {
                setFailure(describe(response.status, body));
                setPhase('failed');

                return;
            }
            let current: Install | null = body as Install;
            setJob(current);

            while (alive.current && current && !current.finished) {
                await new Promise((resolve) => setTimeout(resolve, 2000));
                const next = await fetch(
                    onWorkspace(
                        dockerRoutes.show({
                            ...args,
                            job: current.jobId,
                        }),
                    ).url,
                    {
                        credentials: 'same-origin',
                        headers: { Accept: 'application/json' },
                    },
                ).catch(() => null);
                if (next?.ok) {
                    current = (await next.json()) as Install;
                    setJob(current);
                } else if (next && pollGivesUp(next.status)) {
                    if (!alive.current) return;
                    setFailure(describe(next.status, await next.json().catch(() => ({}))));
                    setPhase('failed');

                    return;
                }
            }
            if (!alive.current || !current) return;

            if (current.state === 'succeeded') {
                setPhase('done');
                installed.current?.();
            } else {
                setFailure(current.error ?? trans('The install didn’t finish. Try again.'));
                setPhase('failed');
            }
        } catch (cause) {
            setFailure(errorMessage(cause));
            setPhase('failed');
        }
    }

    return (
        <div
            className={cn(
                'flex flex-col gap-2.5 rounded-[10px] border-[0.5px] px-3.5 py-3 text-[13px]/5',
                phase === 'done' ? 'border-status-live/30 bg-status-live/8' : 'border-status-pending/30 bg-status-pending/8',
            )}
            role="status"
            aria-live="polite"
        >
            <div className="flex items-start gap-2">
                {phase === 'done' ? (
                    <CircleCheck className="mt-0.5 size-3.5 shrink-0 text-status-live" strokeWidth={2} aria-hidden="true" />
                ) : phase === 'installing' ? (
                    <LoaderCircle className="mt-0.5 size-3.5 shrink-0 animate-spin text-fg-muted" strokeWidth={2} aria-hidden="true" />
                ) : (
                    <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-status-pending" strokeWidth={2} aria-hidden="true" />
                )}
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <p className="text-fg-primary">
                        {phase === 'done'
                            ? job?.version
                                ? trans('Docker :version is on :machine now.', {
                                      version: job.version,
                                      machine: machineName,
                                  })
                                : trans('Docker is on :machine now.', {
                                      machine: machineName,
                                  })
                            : phase === 'installing'
                              ? trans('Installing Docker on :machine…', {
                                    machine: machineName,
                                })
                              : phase === 'confirm'
                                ? trans('Install Docker on :machine? It takes a few minutes.', { machine: machineName })
                                : (message ??
                                  trans('Docker isn’t installed on :machine, and every deploy needs it.', { machine: machineName }))}
                    </p>
                    {phase === 'installing' ? (
                        <p className="truncate font-ui-mono text-[11.5px]/4 text-fg-muted">
                            {job?.log.at(-1) ?? trans('It takes a few minutes. Keep setting up meanwhile.')}
                        </p>
                    ) : phase === 'confirm' ? (
                        <p className="text-[12px]/4 text-fg-muted">
                            {trans('From Docker’s own packages, with Compose and Buildx. Nothing else on the machine changes.')}
                        </p>
                    ) : phase === 'done' ? (
                        <p className="text-[12px]/4 text-fg-muted">{trans('Deploy when you’re ready.')}</p>
                    ) : phase === 'failed' && failure ? (
                        <p className="text-[12px]/4 text-status-down">{failure}</p>
                    ) : null}
                </div>
                {phase === 'confirm' ? (
                    <div className="flex shrink-0 gap-2">
                        <DashButton size="sm" label={trans('Cancel')} onClick={() => setPhase('idle')} />
                        <DashButton size="sm" variant="primary" label={trans('Install')} onClick={() => void install()} />
                    </div>
                ) : phase === 'idle' || phase === 'failed' ? (
                    <DashButton
                        size="sm"
                        className="shrink-0"
                        label={phase === 'failed' ? trans('Try again') : trans('Install Docker')}
                        onClick={() => setPhase('confirm')}
                    />
                ) : null}
            </div>
        </div>
    );
}
