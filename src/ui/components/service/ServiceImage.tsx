/** resources/js/components/service/ServiceImage.vue */
import { Check } from 'lucide-react';
import { useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashSwitch from '@/ui/components/dash/DashSwitch';
import DashTray from '@/ui/components/dash/DashTray';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { DockerHubApp } from '@/ui/components/integrations/dockerHub';
import { shortDigest } from '@/ui/components/integrations/dockerHub';
import { bytes } from '@/ui/components/machines/serviceFormat';
import { networkMessage, responseError } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { SolarCopy as Copy } from '@/ui/lib/solarIcons';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspacePath } from '@/ui/lib/workspaceRoute';
import appsRoutes from '@/ui/routes/workspace/apps';
import dockerHubRoutes from '@/ui/routes/workspace/apps/docker-hub';

type Props = {
    image: DockerHubApp | undefined;
    workspaceSlug: string;
    machineId: number;
    app: string;
    canManage: boolean;
    online: boolean;
};

const row = 'flex min-w-0 items-center gap-3 border-t-[0.5px] border-edge-tray-panel px-3.5 py-2.5 first:border-t-0';
const keyClass = 'w-[112px] shrink-0 text-[13px]/5 tracking-[-0.005em] text-fg-muted';

function send(url: string, method: 'POST' | 'PUT', body?: unknown): Promise<Response | null> {
    return fetch(url, {
        method,
        credentials: 'same-origin',
        headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'X-CSRF-TOKEN': document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
    }).catch(() => null);
}

export default function ServiceImage({ image, workspaceSlug, machineId, app, canManage, online }: Props) {
    const [current, setCurrent] = useState<DockerHubApp | undefined>(image);
    useWatch(image, (next) => setCurrent(next));
    const [pushOn, setPushOn] = useState(image?.push?.on ?? false);
    useWatch(current?.push?.on, (on) => setPushOn(on ?? false));
    const [busy, setBusy] = useState<'update' | 'push' | 'address' | null>(null);
    const [copied, setCopied] = useState(false);

    const args = {
        workspace: workspaceSlug,
        machine: machineId,
        service: app,
    };

    async function update(): Promise<void> {
        setBusy('update');
        const response = await send(onWorkspace(dockerHubRoutes.update(args)).url, 'POST');
        setBusy(null);
        if (!response?.ok) {
            toast.error(response ? await responseError(response) : networkMessage());

            return;
        }
        toast.success(
            trans('Deploying :app onto the newest image of :image.', {
                app,
                image: current?.image ?? '',
            }),
        );
        router.reload({ only: ['app', 'dockerHub'] });
    }

    async function savePush(on: boolean, newAddress = false): Promise<void> {
        setBusy(newAddress ? 'address' : 'push');
        const response = await send(onWorkspace(appsRoutes.dockerHub(args)).url, 'PUT', { redeploy_on_push: on, new_address: newAddress });
        setBusy(null);
        if (!response?.ok) {
            setPushOn(current?.push?.on ?? false);
            toast.error(response ? await responseError(response) : networkMessage());

            return;
        }
        setCurrent(((await response.json()) as { dockerHub: DockerHubApp }).dockerHub);
    }

    async function copyUrl(): Promise<void> {
        const url = current?.push?.url;
        if (!url) return;
        try {
            await navigator.clipboard.writeText(url);
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
        } catch {}
    }

    const state = ((): {
        status: 'live' | 'pending' | 'deploying' | 'stopped';
        label: string;
    } => {
        const value = current;
        if (!value) return { status: 'stopped', label: '' };
        if (value.updating) return { status: 'deploying', label: trans('Updating') };
        if (value.latest === null) return { status: 'stopped', label: trans('Couldn’t check') };

        return value.behind ? { status: 'pending', label: trans('Newer image') } : { status: 'live', label: trans('Up to date') };
    })();

    const delivery = (() => {
        const push = current?.push;
        if (!push?.on) return null;
        if (push.lastPushAt) return trans('Last push :when', { when: timeAgo(push.lastPushAt) });
        if (push.lastDeliveryAt)
            return trans('Docker Hub reached it :when', {
                when: timeAgo(push.lastDeliveryAt),
            });

        return trans('Waiting for the first delivery from Docker Hub.');
    })();

    return (
        <DashTray icon="package-fill" title={trans('Image')} meta={current?.image ?? null} panelClass="py-0.5" actions={current ? <StatusBadge status={state.status} label={state.label} /> : undefined}>
            {current === undefined ? (
                <div className="flex flex-col gap-2 px-3.5 py-3" role="status" aria-label={trans('Loading the image')}>
                    <span className="h-3 w-44 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                    <span className="h-3 w-28 animate-pulse rounded bg-surface-badge motion-reduce:animate-none" />
                </div>
            ) : (
                <ul className="flex flex-col">
                    <li className={row}>
                        <span className={keyClass}>{trans('Running')}</span>
                        <span className="min-w-0 truncate font-ui-mono text-[12.5px]/5 text-fg-primary" title={current.running ?? undefined}>
                            {shortDigest(current.running)}
                        </span>
                    </li>
                    <li className={row}>
                        <span className={keyClass}>{trans(':tag at Docker Hub', { tag: current.tag })}</span>
                        {current.latest ? (
                            <span className={cn('min-w-0 truncate font-ui-mono text-[12.5px]/5', current.behind ? 'text-status-pending' : 'text-fg-primary')} title={current.latest}>
                                {shortDigest(current.latest)}
                            </span>
                        ) : (
                            <span className="min-w-0 text-[12.5px]/5 text-fg-muted">{current.error ?? trans('Couldn’t check')}</span>
                        )}
                        {current.pushedAt || current.size ? (
                            <span className="min-w-0 truncate text-[12px]/4 text-fg-muted max-sm:hidden" suppressHydrationWarning>
                                {[
                                    current.pushedAt
                                        ? trans('pushed :when', {
                                              when: timeAgo(current.pushedAt),
                                          })
                                        : null,
                                    current.size ? bytes(current.size) : null,
                                ]
                                    .filter(Boolean)
                                    .join(' · ')}
                            </span>
                        ) : null}
                        <span className="flex-1" />
                        {current.url ? (
                            <a href={current.url} target="_blank" rel="noopener" className="flex shrink-0 items-center gap-1 text-[12.5px]/5 text-fg-secondary hover:text-fg-primary hover:underline">
                                {trans('Docker Hub')}
                                <FilledIcon name="open-fill" size={12} className="text-fg-muted" />
                            </a>
                        ) : null}
                    </li>
                    {current.behind && canManage ? (
                        <li className={row}>
                            <span className="min-w-0 flex-1 text-[13px]/5 text-fg-secondary">
                                {trans('A newer image was pushed to :tag. Updating deploys it as a new version, so you can roll back.', { tag: current.tag })}
                            </span>
                            <DashButton size="sm" variant="primary" label={trans('Update now')} loading={busy === 'update'} disabled={!online || busy !== null || !!current.updating} onClick={() => void update()} />
                        </li>
                    ) : null}
                    {current.push ? (
                        <li className={cn(row, 'flex-wrap')}>
                            <span className="flex min-w-0 flex-1 flex-col">
                                <span className="text-[13px]/5 text-fg-primary">{trans('Redeploy when a new image is pushed')}</span>
                                <span className="text-[12px]/4 text-fg-muted" suppressHydrationWarning>
                                    {current.push.available
                                        ? (delivery ??
                                          trans('A push of :tag deploys it, with the settings it has now.', {
                                              tag: current.tag,
                                          }))
                                        : trans('Connect Docker Hub in Integrations to turn this on.')}
                                </span>
                            </span>
                            {!current.push.available && canManage ? (
                                <DashButton size="sm" label={trans('Connect')} href={workspacePath('/integrations')} />
                            ) : (
                                <DashSwitch
                                    value={pushOn}
                                    onValueChange={(on) => {
                                        setPushOn(on);
                                        void savePush(on);
                                    }}
                                    label={trans('Redeploy when a new image is pushed')}
                                    disabled={!canManage || busy !== null}
                                />
                            )}
                            {current.push.on && current.push.url ? (
                                <div className="flex w-full flex-col gap-1.5 pt-1">
                                    <div className="flex items-center gap-2">
                                        <code className="min-w-0 flex-1 truncate rounded-[7px] border-[0.5px] border-edge-field bg-surface-field px-2 py-1.5 font-ui-mono text-[11.5px]/4 text-fg-secondary select-all">{current.push.url}</code>
                                        <DashButton size="sm" label={copied ? trans('Copied') : trans('Copy')} icon={copied ? Check : Copy} onClick={() => void copyUrl()} />
                                    </div>
                                    <p className="text-[12px]/4 text-fg-muted">
                                        {trans(
                                            'In Docker Hub, open :repository, go to Webhooks, name it ServerOS and paste this address. Docker Hub’s API can’t add it for you. Anyone with the address can start a redeploy, so keep it private.',
                                            { repository: current.repository },
                                        )}{' '}
                                        <button
                                            type="button"
                                            className="cursor-pointer text-fg-secondary underline decoration-fg-faint underline-offset-2 hover:text-fg-primary disabled:cursor-default"
                                            disabled={busy !== null}
                                            onClick={() => void savePush(true, true)}
                                        >
                                            {trans('Make a new address')}
                                        </button>
                                    </p>
                                </div>
                            ) : null}
                        </li>
                    ) : null}
                </ul>
            )}
        </DashTray>
    );
}
