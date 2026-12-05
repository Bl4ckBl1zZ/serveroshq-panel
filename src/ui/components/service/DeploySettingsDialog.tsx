/** resources/js/components/service/DeploySettingsDialog.vue */
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import DashButton from '@/ui/components/dash/DashButton';
import DashSwitch from '@/ui/components/dash/DashSwitch';
import InputError from '@/ui/components/InputError';
import { getJson } from '@/ui/components/integrations/incidents';
import type { SentryProject, ServiceSentry } from '@/ui/components/integrations/incidents';
import type { ServiceApp } from '@/ui/components/service/serviceTypes';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import { SelectMenu } from '@/ui/components/ui/select';
import { networkMessage, responseError } from '@/ui/lib/errors';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import appsRoutes from '@/ui/routes/workspace/apps';
import integrationRoutes from '@/ui/routes/workspace/integrations';

/** v-model:open → open / onOpenChange. */
type Props = {
    open: boolean;
    onOpenChange?: (open: boolean) => void;
    app: ServiceApp;
    workspaceSlug: string;
    machineId: number;
    sentry?: ServiceSentry | null;
};

const row = 'flex items-start justify-between gap-4 py-3';

function csrf(): string {
    return document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '';
}

export default function DeploySettingsDialog({ open, onOpenChange, app, workspaceSlug, machineId, sentry }: Props) {
    const [branch, setBranch] = useState('main');
    const [onPush, setOnPush] = useState(false);
    const [onlyNewest, setOnlyNewest] = useState(true);
    const [snapshot, setSnapshot] = useState(true);
    const [database, setDatabase] = useState('auto');
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [sentryAccount, setSentryAccount] = useState<number | null>(null);
    const [sentryProject, setSentryProject] = useState('');
    const [sentryProjects, setSentryProjects] = useState<SentryProject[]>([]);
    const [sentryLoading, setSentryLoading] = useState(false);
    const [sentryError, setSentryError] = useState<string | null>(null);

    const sentryAsked = useRef(0);

    async function loadSentryProjects(account: number | null): Promise<void> {
        const ticket = ++sentryAsked.current;
        setSentryProjects([]);
        setSentryError(null);
        if (account === null) {
            setSentryLoading(false);

            return;
        }
        setSentryLoading(true);
        try {
            const { projects } = await getJson<{ projects: SentryProject[] }>(
                onWorkspace(
                    integrationRoutes.options({
                        workspace: workspaceSlug,
                        integration: account,
                    }),
                ).url,
            );
            if (ticket === sentryAsked.current) setSentryProjects(projects);
        } catch (e) {
            if (ticket === sentryAsked.current) setSentryError(e instanceof Error ? e.message : String(e));
        } finally {
            if (ticket === sentryAsked.current) setSentryLoading(false);
        }
    }

    const onOpen = useEffectEvent(() => {
        setBranch(app.deployOnPush?.branch ?? 'main');
        setOnPush(app.deployOnPush?.on ?? false);
        setOnlyNewest(app.deployOnPush?.onlyNewest ?? true);
        setSnapshot(app.snapshotBefore);
        setDatabase(app.database.setting);
        setError(null);
        const account = sentry?.link?.integrationId ?? (sentry?.accounts.length === 1 ? sentry.accounts[0].id : null);
        setSentryAccount(account);
        setSentryProject(sentry?.link?.project ?? '');
        if (sentry?.accounts.length) void loadSentryProjects(account);
    });

    // Vue: watch(open, ..., { immediate: true }).
    useEffect(() => {
        if (!open) return;
        const start = setTimeout(onOpen);

        return () => clearTimeout(start);
    }, [open]);

    const sentryAccountOptions = (sentry?.accounts ?? []).map((a) => ({
        value: a.id,
        label: a.label,
    }));
    const sentryProjectOptions = (() => {
        const listed = sentryProjects.map((p) => ({
            value: p.slug,
            label: p.name,
        }));
        const link = sentry?.link;
        if (link && link.integrationId === sentryAccount && !listed.some((p) => p.value === link.project)) {
            listed.unshift({ value: link.project, label: link.projectName });
        }

        return [{ value: '', label: trans('Don’t send releases') }, ...listed];
    })();
    const sentryChanged = (() => {
        const link = sentry?.link;
        if (!sentry?.accounts.length) return false;
        if (!sentryProject) return !!link;

        return !link || link.integrationId !== sentryAccount || link.project !== sentryProject;
    })();

    function pickSentryAccount(value: string | number | null): void {
        const account = value === null || value === '' ? null : Number(value);
        setSentryAccount(account);
        setSentryProject('');
        void loadSentryProjects(account);
    }

    async function saveSentry(): Promise<boolean> {
        const response = await fetch(
            onWorkspace(
                appsRoutes.sentry({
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
                    'X-CSRF-TOKEN': csrf(),
                },
                body: JSON.stringify(
                    sentryProject && sentryAccount
                        ? {
                              integration: sentryAccount,
                              project: sentryProject,
                          }
                        : { integration: null },
                ),
            },
        ).catch(() => null);
        if (!response?.ok) {
            setError(response ? await responseError(response) : networkMessage());

            return false;
        }

        return true;
    }

    const databaseOptions = (() => {
        const db = app.database;

        return [
            {
                value: 'auto',
                label:
                    db.setting === 'auto' && db.current
                        ? trans('From its settings: :display', {
                              display: db.current.display,
                          })
                        : trans('From its settings'),
            },
            ...db.options,
            { value: 'none', label: trans('None') },
        ];
    })();

    async function save(): Promise<void> {
        setSaving(true);
        setError(null);
        const push = app.deployOnPush;
        const changed = {
            snapshot_before: [snapshot, app.snapshotBefore],
            database: [database, app.database.setting],
            deploy_on_push: [onPush, push?.on],
            push_branch: [branch.trim() || 'main', push?.branch],
            push_only_newest: [onlyNewest, push?.onlyNewest],
        } as const;
        const body = Object.fromEntries(
            Object.entries(changed)
                .filter(([key, [now, before]]) => now !== before && (push || (!key.startsWith('push') && key !== 'deploy_on_push')))
                .map(([key, [now]]) => [key, now]),
        );
        if (Object.keys(body).length === 0) {
            if (sentryChanged && !(await saveSentry())) {
                setSaving(false);

                return;
            }
            onOpenChange?.(false);
            setSaving(false);
            if (sentryChanged) router.reload({ only: ['app', 'sentry'] });

            return;
        }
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
                    'X-CSRF-TOKEN': csrf(),
                },
                body: JSON.stringify(body),
            },
        ).catch(() => null);
        if (!response?.ok) {
            setSaving(false);
            setError(response ? await responseError(response) : networkMessage());

            return;
        }
        if (sentryChanged && !(await saveSentry())) {
            setSaving(false);

            return;
        }
        setSaving(false);
        onOpenChange?.(false);
        router.reload({ only: ['app', 'sentry'] });
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>{trans('Deploy settings')}</DialogTitle>
                    <DialogDescription>{trans('How :app deploys. Changes apply from its next deploy.', { app: app.service })}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col divide-y-[0.5px] divide-edge-row"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void save();
                    }}
                >
                    {app.deployOnPush ? (
                        <>
                            <div className={row}>
                                <span className="flex flex-col gap-0.5">
                                    <span className="text-[13px]/5 text-fg-primary">{trans('Deploy each push')}</span>
                                    <span className="text-[12px]/4 text-fg-muted">{trans('Each push deploys with the settings it has now. Needs the GitHub app on the repository.')}</span>
                                </span>
                                <DashSwitch value={onPush} onValueChange={setOnPush} label={trans('Deploy each push')} />
                            </div>
                            <label className={row} htmlFor="push-branch">
                                <span className="flex flex-col gap-0.5">
                                    <span className="text-[13px]/5 text-fg-primary">{trans('Branch')}</span>
                                    <span className="text-[12px]/4 text-fg-muted">{trans('Pushes to this branch deploy.')}</span>
                                </span>
                                <Input id="push-branch" value={branch} onChange={(event) => setBranch(event.target.value)} className="h-8 w-36 font-ui-mono text-xs" spellCheck={false} autoComplete="off" />
                            </label>
                            {onPush ? (
                                <div className={row}>
                                    <span className="flex flex-col gap-0.5">
                                        <span className="text-[13px]/5 text-fg-primary">{trans('Only build the newest push')}</span>
                                        <span className="text-[12px]/4 text-fg-muted">
                                            {onlyNewest ? trans('A push that comes in while it’s deploying waits, and a newer push replaces it.') : trans('Every push deploys as it comes in, even while another is deploying.')}
                                        </span>
                                    </span>
                                    <DashSwitch value={onlyNewest} onValueChange={setOnlyNewest} label={trans('Only build the newest push')} />
                                </div>
                            ) : null}
                        </>
                    ) : null}
                    <div className={row}>
                        <span className="flex flex-col gap-0.5">
                            <span className="text-[13px]/5 text-fg-primary">{trans('Snapshot data before each deploy')}</span>
                            <span className="text-[12px]/4 text-fg-muted">{trans('So a roll back can put its data back too, with Code and data.')}</span>
                        </span>
                        <DashSwitch value={snapshot} onValueChange={setSnapshot} label={trans('Snapshot data before each deploy')} />
                    </div>
                    {snapshot ? (
                        <div className={row}>
                            <span className="flex flex-col gap-0.5">
                                <span className="text-[13px]/5 text-fg-primary">{trans('Its database')}</span>
                                <span className="text-[12px]/4 text-fg-muted">
                                    {app.database.current
                                        ? trans('Snapshotted with each deploy, and put back by Code and data.')
                                        : app.database.options.length
                                          ? trans('None found in its settings. Pick one if it keeps its data there.')
                                          : trans('No database ServerOS manages on this machine.')}
                                </span>
                            </span>
                            <SelectMenu value={database} onValueChange={setDatabase} className="ds-raised-button h-8 max-w-44 text-[13px]" options={databaseOptions} />
                        </div>
                    ) : null}
                    {sentry?.accounts.length ? (
                        <>
                            {sentry.accounts.length > 1 ? (
                                <div className={row}>
                                    <span className="flex flex-col gap-0.5">
                                        <span className="text-[13px]/5 text-fg-primary">{trans('Sentry account')}</span>
                                    </span>
                                    <SelectMenu value={sentryAccount} className="ds-raised-button h-8 w-40 shrink-0 text-[13px]" options={sentryAccountOptions} placeholder={trans('Pick one')} onValueChange={pickSentryAccount} />
                                </div>
                            ) : null}
                            <div className={row}>
                                <span className="flex flex-col gap-0.5">
                                    <span className="text-[13px]/5 text-fg-primary">{trans('Sentry project')}</span>
                                    <span className={cn('text-[12px]/4', sentryError ? 'text-status-down' : 'text-fg-muted')}>
                                        {sentryError ?? trans('Each deploy makes a release there with its commit, and sets SENTRY_RELEASE on the app.')}
                                    </span>
                                </span>
                                <SelectMenu
                                    value={sentryProject}
                                    onValueChange={setSentryProject}
                                    className="ds-raised-button h-8 w-40 shrink-0 text-[13px]"
                                    options={sentryProjectOptions}
                                    placeholder={sentryLoading ? trans('Loading') : undefined}
                                    disabled={!sentryAccount || sentryLoading}
                                />
                            </div>
                        </>
                    ) : null}
                    <div className="flex flex-col gap-3 pt-4">
                        <InputError message={error ?? undefined} />
                        <div className="flex justify-end gap-2">
                            <DashButton size="sm" label={trans('Cancel')} onClick={() => onOpenChange?.(false)} />
                            <DashButton size="sm" variant="primary" type="submit" label={trans('Save')} loading={saving} />
                        </div>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}
