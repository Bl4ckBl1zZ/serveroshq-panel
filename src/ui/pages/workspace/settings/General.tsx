/** resources/js/pages/workspace/settings/General.vue */
import { Mail } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import DashSwitch from '@/ui/components/dash/DashSwitch';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import AlertsDialog from '@/ui/components/monitors/AlertsDialog';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import AppButton from '@/ui/components/workspace/AppButton';
import DangerButton from '@/ui/components/workspace/DangerButton';
import MailHealthTile from '@/ui/components/workspace/MailHealthTile';
import type { MailHealthState } from '@/ui/components/workspace/MailHealthTile';
import PanelBackupsTile from '@/ui/components/workspace/PanelBackupsTile';
import type { PanelBackupsState } from '@/ui/components/workspace/PanelBackupsTile';
import PanelHealthTile from '@/ui/components/workspace/PanelHealthTile';
import type { PanelHealthState } from '@/ui/components/workspace/PanelHealthTile';
import PanelUpdateTile from '@/ui/components/workspace/PanelUpdateTile';
import type { PanelUpdateState } from '@/ui/components/workspace/PanelUpdateTile';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import SupportBundleTile from '@/ui/components/workspace/SupportBundleTile';
import SettingsItemRow from '@/ui/components/workspace/settings/SettingsItemRow';
import SettingsSection from '@/ui/components/workspace/settings/SettingsSection';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router, useForm, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace, workspaceAddress } from '@/ui/lib/workspaceRoute';
import githubRoutes from '@/ui/routes/workspace/github';
import alertRoutes from '@/ui/routes/workspace/monitors/alerts';
import registryRoutes from '@/ui/routes/workspace/registries';
import settings from '@/ui/routes/workspace/settings';
import logo from '@/ui/routes/workspace/settings/logo';
import type { Workspace } from '@/ui/types';

type Props = {
    workspace: Workspace;
    canManageSettings: boolean;
    canDelete: boolean;
    canManageAlerts: boolean;
    alerts: {
        email: boolean;
        webhook: string | null;
        webhookSet: boolean;
        telegram: { chat: string | null; set: boolean };
        muted: string[];
    };
    github:
        | {
              id: number;
              account: string;
              organisation: boolean;
              repositories: number | null;
              manageUrl: string;
          }[]
        | null;
    githubSetup: {
        ready: boolean;
        canSetUp: boolean;
        fromEnvironment: boolean;
    } | null;
    panelUpdate: PanelUpdateState | null;
    mailHealth: MailHealthState | null;
    panelBackups: PanelBackupsState | null;
    panelHealth: PanelHealthState | null;
    registries:
        | {
              id: number;
              host: string;
              label: string;
              username: string;
              addedAt: string | null;
              integration?: number | null;
          }[]
        | null;
};

const fieldLabel = 'text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary';

function githubLine(account: { organisation: boolean; repositories: number | null }): string {
    const kind = account.organisation ? trans('Organisation') : trans('Personal account');
    const reach =
        account.repositories === null
            ? trans('all repositories')
            : account.repositories === 1
              ? trans('1 repository')
              : trans(':count repositories', { count: String(account.repositories) });

    return `${kind} · ${reach}`;
}

export default function General({
    workspace,
    canManageSettings,
    canDelete,
    canManageAlerts,
    alerts,
    github,
    githubSetup,
    panelUpdate,
    mailHealth,
    panelBackups,
    panelHealth,
    registries,
}: Props) {
    const page = usePage<{ errors: Record<string, string | undefined> }>();
    const slug = workspace.slug;

    const nameForm = useForm({ name: workspace.name });

    useWatch(workspace.name, (name) => {
        nameForm.setDefaults({ name });
        nameForm.setData({ name });
    });

    function saveName(e: FormEvent): void {
        e.preventDefault();
        nameForm.patch(onWorkspace(settings.update(slug)).url, { preserveScroll: true });
    }

    const address = (() => {
        const full = workspaceAddress(workspace.url);
        const at = full.lastIndexOf(slug);

        return at === -1 ? { before: full, slug: '', after: '' } : { before: full.slice(0, at), slug, after: full.slice(at + slug.length) };
    })();

    const logoInput = useRef<HTMLInputElement>(null);
    const [uploadingLogo, setUploadingLogo] = useState(false);

    function uploadLogo(event: ChangeEvent<HTMLInputElement>): void {
        const file = event.target.files?.[0];

        if (!file) {
            return;
        }

        router.post(
            onWorkspace(logo.update(slug)).url,
            { logo: file },
            {
                forceFormData: true,
                preserveScroll: true,
                onStart: () => setUploadingLogo(true),
                onFinish: () => {
                    setUploadingLogo(false);

                    if (logoInput.current) {
                        logoInput.current.value = '';
                    }
                },
            },
        );
    }

    function removeLogo(): void {
        router.delete(onWorkspace(logo.destroy(slug)).url, { preserveScroll: true });
    }

    const [alertsOpen, setAlertsOpen] = useState(false);
    const [emailAlerts, setEmailAlertsState] = useState(alerts.email);
    const [savingEmail, setSavingEmail] = useState(false);

    useWatch(alerts.email, (on) => setEmailAlertsState(on));

    function setEmailAlerts(on: boolean): void {
        setEmailAlertsState(on);
        router.put(
            onWorkspace(alertRoutes.update(slug)).url,
            { email: on, webhook: alerts.webhook },
            {
                preserveScroll: true,
                onStart: () => setSavingEmail(true),
                onFinish: () => setSavingEmail(false),
                onError: () => setEmailAlertsState(alerts.email),
            },
        );
    }

    const webhook = ((): { brand: 'slack' | 'discord' | null; title: string; description: string } => {
        const url = alerts.webhook;

        if (!alerts.webhookSet) {
            return { brand: null, title: trans('Slack, Discord or a webhook'), description: trans('Not connected') };
        }

        let host = '';

        try {
            host = url ? new URL(url).hostname : '';
        } catch {
            host = '';
        }

        if (host === 'hooks.slack.com') {
            return { brand: 'slack', title: 'Slack', description: trans('Posts to your Slack channel') };
        }

        if (/(^|\.)discord(app)?\.com$/.test(host)) {
            return { brand: 'discord', title: 'Discord', description: trans('Posts to your Discord channel') };
        }

        return {
            brand: null,
            title: trans('Webhook'),
            description: host ? trans('Posts to :host', { host }) : trans('Posts to your webhook'),
        };
    })();

    const mutedLine =
        alerts.muted.length === 0
            ? trans('Every kind of alert is on.')
            : trans(alerts.muted.length === 1 ? ':count kind is switched off.' : ':count kinds are switched off.', { count: String(alerts.muted.length) });

    function disconnectGitHub(id: number, account: string): void {
        if (!window.confirm(trans('Disconnect :account? Its private repositories can’t be deployed until it’s connected again.', { account: String(account) }))) {
            return;
        }

        router.delete(onWorkspace(githubRoutes.destroy({ workspace: slug, installation: id })).url, { preserveScroll: true });
    }

    const [registryOpen, setRegistryOpenState] = useState(false);
    const registryForm = useForm({ host: '', username: '', password: '' });

    function setRegistryOpen(open: boolean): void {
        setRegistryOpenState(open);
        if (!open) return;
        registryForm.reset();
        registryForm.clearErrors();
    }

    function addRegistry(e: FormEvent): void {
        e.preventDefault();
        registryForm.post(onWorkspace(registryRoutes.store(slug)).url, {
            preserveScroll: true,
            onSuccess: () => setRegistryOpenState(false),
        });
    }

    function removeRegistry(id: number, label: string): void {
        if (!window.confirm(trans('Remove the login for :name? Deploys that pull private images from it will fail until it’s added again.', { name: label }))) {
            return;
        }

        router.delete(onWorkspace(registryRoutes.destroy({ workspace: slug, registry: id })).url, { preserveScroll: true });
    }

    const [confirmingDelete, setConfirmingDeleteState] = useState(false);
    const deleteForm = useForm({ confirmation: '' });

    function setConfirmingDelete(open: boolean): void {
        setConfirmingDeleteState(open);
        if (!open) {
            deleteForm.reset();
            deleteForm.clearErrors();
        }
    }

    function deleteWorkspace(e: FormEvent): void {
        e.preventDefault();
        if (deleteForm.processing) {
            return;
        }

        deleteForm.delete(onWorkspace(settings.destroy(slug)).url, { preserveScroll: true });
    }

    return (
        <>
            <Head title={trans('Workspace settings')} />

            <SettingsSection
                id="workspace"
                icon="settings-fill"
                title={trans('Workspace')}
                description={
                    canManageSettings ? trans('How the workspace appears to everyone in it.') : trans('How the workspace appears to everyone in it. Only owners and admins can change these.')
                }
                padded={false}
                footer={
                    canManageSettings ? <DashButton variant="primary" type="submit" form="workspace-form" label={trans('Save')} loading={nameForm.processing} /> : undefined
                }
            >
                <form id="workspace-form" className="dash-card-row" onSubmit={saveName}>
                    <label htmlFor="workspace-name" className={fieldLabel}>
                        {trans('Name')}
                    </label>
                    <div className="dash-field">
                        <input
                            id="workspace-name"
                            value={nameForm.data.name}
                            onChange={(e) => nameForm.setData('name', e.target.value)}
                            name="name"
                            required
                            maxLength={255}
                            disabled={!canManageSettings}
                        />
                    </div>
                    <InputError message={nameForm.errors.name} />
                </form>

                <div className="dash-card-row">
                    <label htmlFor="workspace-address" className={fieldLabel}>
                        {trans('Address')}
                    </label>
                    <div className="dash-field bg-surface-field-readonly! font-ui-mono tracking-normal">
                        <span id="workspace-address" className="min-w-0 truncate" role="textbox" aria-readonly="true">
                            <span className="text-fg-faint">{address.before}</span>
                            <span className="text-fg-tertiary">{address.slug}</span>
                            <span className="text-fg-faint">{address.after}</span>
                        </span>
                    </div>
                    <p className="text-[12.5px]/[18px] tracking-[-0.005em] text-fg-tertiary">{trans('The address can’t be changed yet.')}</p>
                </div>

                <SettingsItemRow
                    title={trans('Logo')}
                    description={trans('Shown in the sidebar, on your status page and in emails.')}
                    lead={
                        <span
                            className={cn(
                                'flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-[8px] text-[16px]/5 font-medium tracking-[-0.01em] text-white shadow-[0_1px_1.5px_rgb(0_0_0/0.5)]',
                                workspace.logoUrl ? 'bg-surface-card' : 'bg-linear-to-b from-[#3d6bff] to-[#2a4fd6] shadow-[0_1px_1.5px_rgb(0_0_0/0.5),inset_0_1px_0_rgb(255_255_255/0.22)]',
                            )}
                            aria-hidden="true"
                        >
                            {workspace.logoUrl ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={workspace.logoUrl} alt="" className="size-full object-cover" />
                            ) : (
                                workspace.name.charAt(0).toUpperCase()
                            )}
                        </span>
                    }
                    actions={
                        canManageSettings ? (
                            <>
                                <input
                                    ref={logoInput}
                                    type="file"
                                    name="logo"
                                    accept="image/png,image/jpeg,image/webp,image/gif"
                                    className="sr-only"
                                    tabIndex={-1}
                                    aria-hidden="true"
                                    onChange={uploadLogo}
                                />
                                <DashButton label={workspace.logoUrl ? trans('Change') : trans('Upload')} loading={uploadingLogo} onClick={() => logoInput.current?.click()} />
                                {workspace.logoUrl ? <DashButton label={trans('Remove')} onClick={removeLogo} /> : null}
                            </>
                        ) : undefined
                    }
                >
                    <InputError message={page.props.errors.logo} className="mt-1" />
                </SettingsItemRow>
            </SettingsSection>

            {canManageAlerts ? (
                <SettingsSection id="alerts" icon="info-fill" title={trans('Alerts')} description={trans('Who hears about it when something breaks.')} padded={false}>
                    <SettingsItemRow
                        title={trans('Email')}
                        description={trans('To owners and admins')}
                        icon={<Mail className="size-[15px] text-fg-secondary" strokeWidth={1.25} />}
                        actions={<DashSwitch value={emailAlerts} label={trans('Email alerts')} disabled={savingEmail} onValueChange={setEmailAlerts} />}
                    />

                    <SettingsItemRow
                        title={webhook.title}
                        description={webhook.description}
                        icon={webhook.brand ? <BrandLogo name={webhook.brand} /> : <FilledIcon name="globe-fill" className="text-fg-tertiary" />}
                        actions={<DashButton label={alerts.webhookSet ? trans('Change') : trans('Connect')} onClick={() => setAlertsOpen(true)} />}
                    />

                    <SettingsItemRow
                        title="Telegram"
                        description={alerts.telegram.set ? (alerts.telegram.chat ? trans('Posts to chat :chat', { chat: alerts.telegram.chat }) : trans('Connected')) : trans('Not connected')}
                        icon={<BrandLogo name="telegram" />}
                        actions={<DashButton label={alerts.telegram.set ? trans('Change') : trans('Connect')} onClick={() => setAlertsOpen(true)} />}
                    />

                    <SettingsItemRow
                        title={trans('What you hear about')}
                        description={mutedLine}
                        icon={<FilledIcon name="sliders" className="text-fg-tertiary" />}
                        actions={<DashButton label={trans('Choose')} onClick={() => setAlertsOpen(true)} />}
                    />
                </SettingsSection>
            ) : null}
            <AlertsDialog open={alertsOpen} onOpenChange={setAlertsOpen} alerts={alerts} />

            {github ? (
                <SettingsSection
                    id="github"
                    logo="github"
                    title="GitHub"
                    description={trans('Deploy from your repositories and get pull request previews.')}
                    padded={false}
                    footer={
                        !githubSetup || githubSetup.ready ? (
                            <div className="flex grow flex-wrap items-center gap-2">
                                <a href={onWorkspace(githubRoutes.connect(workspace.slug)).url} className="dash-button dash-button--secondary">
                                    {github.length ? trans('Connect another account') : trans('Connect GitHub')}
                                </a>
                                {githubSetup?.canSetUp ? (
                                    <Link href={onWorkspace(githubRoutes.app(workspace.slug)).url} className="px-2 text-[13px]/5 font-medium text-fg-tertiary hover:text-fg-primary">
                                        {trans('GitHub App')}
                                    </Link>
                                ) : null}
                            </div>
                        ) : undefined
                    }
                >
                    {githubSetup && !githubSetup.ready ? (
                        <SettingsItemRow
                            title={trans('No GitHub App yet')}
                            description={
                                githubSetup.canSetUp
                                    ? trans(
                                          'This install needs a GitHub App of its own before it can deploy private repositories. Setting one up takes about a minute, and we’ll walk you through it.',
                                      )
                                    : trans(
                                          'This install doesn’t have a GitHub App yet. Ask the workspace owner to set one up in Developers › GitHub App. Public repositories deploy without it.',
                                      )
                            }
                            icon={<BrandLogo name="github" />}
                            actions={githubSetup.canSetUp ? <DashButton href={onWorkspace(githubRoutes.app(workspace.slug)).url} label={trans('Set up GitHub')} /> : undefined}
                        />
                    ) : (
                        <>
                            {github.map((account) => (
                                <SettingsItemRow
                                    key={account.id}
                                    title={account.account}
                                    description={githubLine(account)}
                                    icon={<BrandLogo name="github" />}
                                    actions={
                                        <>
                                            <DashButton href={account.manageUrl} external label={trans('Choose repositories')} />
                                            <DashButton label={trans('Disconnect')} onClick={() => disconnectGitHub(account.id, account.account)} />
                                        </>
                                    }
                                />
                            ))}
                            {github.length === 0 ? (
                                <SettingsItemRow title={trans('Not connected')} description={trans('Public repositories deploy without it.')} icon={<BrandLogo name="github" />} />
                            ) : null}
                        </>
                    )}
                </SettingsSection>
            ) : null}

            {registries ? (
                <SettingsSection
                    id="registries"
                    icon="package-fill"
                    title={trans('Container registries')}
                    description={trans('Logins for private images. Public images deploy without one.')}
                    padded={false}
                    footer={
                        <div className="flex grow items-center">
                            <DashButton label={trans('Add a registry login')} onClick={() => setRegistryOpen(true)} />
                        </div>
                    }
                >
                    {registries.map((registry) => (
                        <SettingsItemRow
                            key={registry.id}
                            title={registry.host}
                            description={
                                registry.integration
                                    ? trans('As :username, from the Docker Hub account in Integrations', { username: registry.username })
                                    : trans('As :username', { username: registry.username })
                            }
                            icon={<BrandLogo name={`${registry.label} ${registry.host}`} />}
                            actions={<DashButton label={trans('Remove')} onClick={() => removeRegistry(registry.id, registry.label)} />}
                        />
                    ))}
                    {registries.length === 0 ? (
                        <SettingsItemRow title={trans('None yet')} description={trans('Public images deploy without a login.')} icon={<FilledIcon name="box" className="text-fg-tertiary" />} />
                    ) : null}
                </SettingsSection>
            ) : null}

            {panelUpdate ? <PanelUpdateTile state={panelUpdate} /> : null}

            {mailHealth ? <MailHealthTile state={mailHealth} /> : null}
            {panelBackups ? <PanelBackupsTile state={panelBackups} /> : null}
            {panelHealth ? <PanelHealthTile state={panelHealth} /> : null}
            {panelUpdate ? <SupportBundleTile /> : null}

            {canDelete ? (
                <SettingsSection id="danger-zone" icon="info-fill" title={trans('Danger zone')} description={trans('Actions here can’t be undone.')} padded={false} danger>
                    <SettingsItemRow
                        title={trans('Delete workspace')}
                        description={trans('Removes :name, its machine connections, monitors and backup settings. Your servers keep running.', { name: workspace.name })}
                        actions={
                            <DashButton onClick={() => setConfirmingDelete(true)}>
                                <span className="text-status-down">{trans('Delete workspace')}</span>
                            </DashButton>
                        }
                    />
                </SettingsSection>
            ) : null}

            <Dialog open={registryOpen} onOpenChange={setRegistryOpen}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{trans('Add a registry login')}</DialogTitle>
                        <DialogDescription>
                            {trans(
                                'For Docker Hub, GitHub’s registry (ghcr.io) or your own. Use a token that can only read images. It’s sent to a machine only while it deploys, and never shown again.',
                            )}
                        </DialogDescription>
                    </DialogHeader>
                    <form className="flex flex-col gap-4" onSubmit={addRegistry}>
                        <div className="grid gap-2">
                            <label htmlFor="registry-host" className="text-[13px]/5">
                                {trans('Registry')}
                            </label>
                            <Input
                                id="registry-host"
                                value={registryForm.data.host}
                                onChange={(e) => registryForm.setData('host', e.target.value)}
                                placeholder={trans('docker.io, ghcr.io or registry.example.com')}
                                autoComplete="off"
                                autoCapitalize="off"
                                spellCheck="false"
                                className="font-ui-mono"
                            />
                            <InputError message={registryForm.errors.host} />
                        </div>
                        <div className="grid gap-2">
                            <label htmlFor="registry-username" className="text-[13px]/5">
                                {trans('Username')}
                            </label>
                            <Input
                                id="registry-username"
                                value={registryForm.data.username}
                                onChange={(e) => registryForm.setData('username', e.target.value)}
                                autoComplete="off"
                                autoCapitalize="off"
                                spellCheck="false"
                            />
                            <InputError message={registryForm.errors.username} />
                        </div>
                        <div className="grid gap-2">
                            <label htmlFor="registry-password" className="text-[13px]/5">
                                {trans('Password or token')}
                            </label>
                            <Input
                                id="registry-password"
                                value={registryForm.data.password}
                                onChange={(e) => registryForm.setData('password', e.target.value)}
                                type="password"
                                autoComplete="new-password"
                            />
                            <InputError message={registryForm.errors.password} />
                        </div>
                        <div className="flex justify-end gap-2">
                            <AppButton size="sm" onClick={() => setRegistryOpen(false)}>
                                {` ${trans('Cancel')} `}
                            </AppButton>
                            <SubmitButton label={trans('Save')} busyLabel={trans('Saving…')} processing={registryForm.processing} />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

            <Dialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
                <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-md">
                    <DialogHeader>
                        <DialogTitle>{trans('Delete :name?', { name: workspace.name })}</DialogTitle>
                        <DialogDescription>{trans("This permanently deletes the workspace, its machines, members and invitations. It can't be undone.")}</DialogDescription>
                    </DialogHeader>
                    <form className="flex flex-col gap-4" onSubmit={deleteWorkspace}>
                        <div className="grid gap-2">
                            <label htmlFor="delete-confirmation" className="text-[13px]/5">
                                {' ' + trans('Type')} <span className="font-ui-mono text-(--ds-text)">{workspace.slug}</span> {trans('to confirm.') + ' '}
                            </label>
                            <Input
                                id="delete-confirmation"
                                value={deleteForm.data.confirmation}
                                onChange={(e) => deleteForm.setData('confirmation', e.target.value)}
                                autoComplete="off"
                                autoCapitalize="off"
                                spellCheck="false"
                                className="font-ui-mono"
                            />
                            <InputError message={deleteForm.errors.confirmation} />
                        </div>
                        <div className="flex justify-end gap-2">
                            <AppButton size="sm" onClick={() => setConfirmingDelete(false)}>
                                {` ${trans('Cancel')} `}
                            </AppButton>
                            <DangerButton
                                label={trans('Delete workspace')}
                                processing={deleteForm.processing}
                                disabled={!deleteForm.processing && deleteForm.data.confirmation !== workspace.slug}
                                error={deleteForm.errors.confirmation}
                            />
                        </div>
                    </form>
                </DialogContent>
            </Dialog>
        </>
    );
}
