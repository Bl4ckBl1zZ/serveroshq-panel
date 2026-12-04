/** resources/js/components/service/ServiceDeploys.vue */
import { useState } from 'react';
import type { DragEvent } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashSwitch from '@/ui/components/dash/DashSwitch';
import DashTray from '@/ui/components/dash/DashTray';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import type { ServiceSentry } from '@/ui/components/integrations/incidents';
import type { AppVersion, ServiceApp } from '@/ui/components/service/serviceTypes';
import { networkMessage, responseError } from '@/ui/lib/errors';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import appsRoutes from '@/ui/routes/workspace/apps';

type Props = {
    app: ServiceApp | null;
    workspaceSlug: string;
    machineId: number;
    canManage: boolean;
    canRollBack: boolean;
    messages?: Record<string, string>;
    sentry?: ServiceSentry | null;
    onRollback?: (version: AppVersion) => void;
    onSettings?: () => void;
    onDrop?: (file: File | undefined) => void;
};

function issues(count: number | null): string {
    if (count === null) return trans('Sentry');
    if (count === 0) return trans('No new issues');

    return count === 1 ? trans('1 new issue') : trans(':count new issues', { count: String(count) });
}

export default function ServiceDeploys({ app, workspaceSlug, machineId, canManage, canRollBack, messages, sentry, onRollback, onSettings, onDrop }: Props) {
    const [onPush, setOnPush] = useState(app?.deployOnPush?.on ?? false);
    useWatch(app?.deployOnPush?.on, (on) => {
        if (on !== undefined) setOnPush(on);
    });
    const [saving, setSaving] = useState(false);
    const [dragging, setDragging] = useState(false);

    async function savePush(on: boolean): Promise<void> {
        if (!app) return;
        setSaving(true);
        const response = await fetch(
            onWorkspace(
                appsRoutes.settings({
                    workspace: workspaceSlug,
                    machine: machineId,
                    service: app.service,
                }),
            ).url,
            {
                method: 'PUT',
                credentials: 'same-origin',
                headers: {
                    Accept: 'application/json',
                    'Content-Type': 'application/json',
                    'X-CSRF-TOKEN': document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '',
                },
                body: JSON.stringify({
                    deploy_on_push: on,
                    push_branch: app.deployOnPush?.branch ?? 'main',
                }),
            },
        ).catch(() => null);
        setSaving(false);
        if (!response?.ok) {
            setOnPush(!on);
            toast.error(response ? await responseError(response) : networkMessage());

            return;
        }
        router.reload({ only: ['app'] });
    }

    function source(version: AppVersion): string {
        const message = messages?.[version.commit];
        if (message) return message;
        if (!version.repo) return trans('Uploaded .zip');

        return version.push ? trans('Push to :repo', { repo: version.repo }) : version.repo;
    }

    function meta(version: AppVersion): string {
        return [version.by, version.deployedAt ? timeAgo(version.deployedAt) : null].filter(Boolean).join(' · ');
    }

    function drop(event: DragEvent): void {
        event.preventDefault();
        setDragging(false);
        if (app && canManage) onDrop?.(event.dataTransfer?.files[0]);
    }

    return (
        <DashTray
            icon="upload-fill"
            title={trans('Deploys')}
            className={cn('shrink-0 transition-shadow', dragging && 'ring-2 ring-dash-blue/60')}
            onDragOver={(event) => {
                event.preventDefault();
                setDragging(!!app && canManage);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={drop}
            actions={
                app?.deployOnPush ? (
                    <div className="flex items-center gap-2">
                        <span className="text-[13px]/5 tracking-[-0.005em] whitespace-nowrap text-fg-muted max-sm:hidden">{trans('Deploy each push to')}</span>
                        <button
                            type="button"
                            className="flex h-5 cursor-pointer items-center rounded-[5px] border-[0.5px] border-edge-strong bg-surface-badge px-1.5 font-ui-mono text-[12px]/4 text-fg-secondary hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring) disabled:cursor-default"
                            title={trans('Deploy settings')}
                            disabled={!canManage}
                            onClick={() => onSettings?.()}
                        >
                            {app.deployOnPush.branch}
                        </button>
                        <DashSwitch
                            value={onPush}
                            onValueChange={(on) => {
                                setOnPush(on);
                                void savePush(on);
                            }}
                            label={trans('Deploy each push')}
                            disabled={!canManage || saving}
                        />
                    </div>
                ) : app && canManage ? (
                    <DashButton size="sm" label={trans('Settings')} onClick={() => onSettings?.()} />
                ) : undefined
            }
        >
            <ul className="flex flex-col px-[18px] pt-3 pb-3.5">
                {app
                    ? app.versions.map((version) => {
                          const release = sentry?.releases[version.commit];

                          return (
                              <li key={version.id} className="group flex h-11 items-center gap-3 rounded-[8px] pr-2 pl-2.5 focus-within:bg-surface-raised hover:bg-surface-raised">
                                  <span className="shrink-0 font-ui-mono text-[12px]/4 text-fg-muted">{version.commit.slice(0, 7)}</span>
                                  <span className="min-w-0 flex-1 truncate text-[13px]/5 tracking-[-0.005em] text-fg-primary">{source(version)}</span>
                                  <span className="shrink-0 text-[12px]/4 tracking-[-0.005em] whitespace-nowrap text-fg-muted max-sm:hidden" suppressHydrationWarning>
                                      {meta(version)}
                                  </span>
                                  {release ? (
                                      <a
                                          href={release.url}
                                          target="_blank"
                                          rel="noopener"
                                          className={cn(
                                              'flex shrink-0 items-center gap-1 rounded-[5px] px-1 text-[12px]/4 tracking-[-0.005em] whitespace-nowrap hover:bg-surface-hover hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring)',
                                              (release.newIssues ?? 0) > 0 ? 'text-status-pending' : 'text-fg-muted',
                                          )}
                                          title={trans('Its release in Sentry')}
                                      >
                                          {issues(release.newIssues)}
                                          <FilledIcon name="open-fill" size={11} />
                                      </a>
                                  ) : null}
                                  {version.live ? (
                                      <span className="flex h-[22px] shrink-0 items-center gap-[5px] rounded-[11px] bg-status-live/14 pr-2 pl-[7px] text-[12px]/4 font-medium tracking-[-0.005em] text-status-live">
                                          <span className="size-1.5 rounded-full bg-status-live" aria-hidden="true" />
                                          {trans('Live')}
                                      </span>
                                  ) : (
                                      <span className="flex w-[52px] shrink-0 justify-end group-focus-within:w-[78px] group-hover:w-[78px] max-md:w-[78px]">
                                          {canManage ? (
                                              <DashButton
                                                  size="sm"
                                                  className="opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 max-md:opacity-100"
                                                  label={trans('Roll back')}
                                                  disabled={!canRollBack}
                                                  onClick={() => onRollback?.(version)}
                                              />
                                          ) : null}
                                      </span>
                                  )}
                              </li>
                          );
                      })
                    : null}
                {!app || !app.versions.length ? (
                    <li className="flex h-11 items-center pr-2 pl-2.5 text-[13px]/5 tracking-[-0.005em] text-fg-muted">
                        {app ? trans('No deploys kept on the machine yet.') : trans('ServerOS didn’t deploy this service, so it has no deploys to show.')}
                    </li>
                ) : null}
            </ul>
        </DashTray>
    );
}
