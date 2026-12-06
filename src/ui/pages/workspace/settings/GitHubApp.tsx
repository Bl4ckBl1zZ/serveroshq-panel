/** resources/js/pages/workspace/settings/GitHubApp.vue */
import { Check } from 'lucide-react';
import { useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import { Checkbox } from '@/ui/components/ui/checkbox';
import { Input } from '@/ui/components/ui/input';
import AppButton from '@/ui/components/workspace/AppButton';
import DangerButton from '@/ui/components/workspace/DangerButton';
import SettingsLine from '@/ui/components/workspace/SettingsLine';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import Tile from '@/ui/components/workspace/Tile';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router, useForm } from '@/ui/lib/inertia';
import { SolarCopy as Copy, SolarGitBranch as GitBranch, SolarKey as Key } from '@/ui/lib/solarIcons';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import githubRoutes from '@/ui/routes/workspace/github';
import githubAppRoutes from '@/ui/routes/workspace/github/app';
import settingsRoutes from '@/ui/routes/workspace/settings';
import type { Workspace } from '@/ui/types';

type Props = {
    workspace: Workspace;
    app: {
        source: 'environment' | 'settings';
        name: string | null;
        owner: string | null;
        url: string | null;
        id: string | null;
    } | null;
    connected: number;
    urls: {
        homepage: string;
        callback: string;
        webhook: string;
        created: string;
    };
    manifest: Record<string, unknown>;
    webhooks: boolean;
    state: string;
    defaultName: string;
    webhookSecret: string;
};

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)';
const muted = 'text-[13px]/5 text-(--ds-text-muted)';
const code = 'block min-w-0 grow truncate rounded-md border border-(--ds-border) bg-(--ds-field) px-2.5 py-1.5 font-ui-mono text-[12px]/5';
const copyButton =
    'flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-(--ds-text-muted) hover:bg-(--ds-hover) hover:text-(--ds-text) ' + focusRing;
const textarea =
    'w-full rounded-md border border-input bg-(--ds-field) px-3 py-2 font-ui-mono text-[12px]/5 text-(--ds-text) outline-none placeholder:text-(--ds-text-faint) focus:border-ring focus:ring-[3px] focus:ring-ring/50';

export default function GitHubApp({ workspace, app, connected, urls, manifest, webhooks, state, defaultName, webhookSecret }: Props) {
    const connectHref = onWorkspace(githubRoutes.connect(workspace.slug)).url;
    const backHref = `${onWorkspace(settingsRoutes.general(workspace.slug)).url}#github`;

    const form = useForm({
        app_id: '',
        client_id: '',
        client_secret: '',
        private_key: '',
        webhook_secret: webhooks ? webhookSecret : '',
    });

    const [name, setName] = useState(defaultName);
    const [owner, setOwner] = useState<'personal' | 'organisation'>('personal');
    const [organisation, setOrganisation] = useState('');
    const [anyone, setAnyone] = useState(false);
    const manifestForm = useRef<HTMLFormElement>(null);
    const [showManual, setShowManual] = useState(false);
    const [copied, setCopied] = useState<string | null>(null);

    const organisationValid = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(organisation.trim());
    const nameValid = (() => {
        const value = name.trim();

        return value.length > 0 && value.length <= 34;
    })();
    const canCreate = nameValid && (owner === 'personal' || organisationValid);
    const manifestAction = (() => {
        const encoded = encodeURIComponent(state);

        return owner === 'organisation'
            ? `https://github.com/organizations/${encodeURIComponent(organisation.trim())}/settings/apps/new?state=${encoded}`
            : `https://github.com/settings/apps/new?state=${encoded}`;
    })();
    const manifestJson = JSON.stringify({ ...manifest, name: name.trim(), public: anyone });
    const newAppUrl =
        owner === 'organisation' && organisationValid
            ? `https://github.com/organizations/${encodeURIComponent(organisation.trim())}/settings/apps/new`
            : 'https://github.com/settings/apps/new';

    const values = [
        { key: 'homepage', label: trans('Homepage URL'), value: urls.homepage },
        { key: 'callback', label: trans('Callback URL'), value: urls.callback },
        ...(webhooks
            ? [
                  { key: 'webhook', label: trans('Webhook URL'), value: urls.webhook },
                  { key: 'secret', label: trans('Webhook secret'), value: form.data.webhook_secret },
              ]
            : []),
    ];

    function createOnGitHub(): void {
        if (!canCreate) {
            return;
        }
        manifestForm.current?.submit();
    }

    function save(e: FormEvent): void {
        e.preventDefault();
        form.put(onWorkspace(githubAppRoutes.store(workspace.slug)).url, { preserveScroll: true });
    }

    function readKey(event: ChangeEvent<HTMLInputElement>): void {
        const file = event.target.files?.[0];
        if (!file) {
            return;
        }
        const reader = new FileReader();
        reader.onload = () => {
            form.setData('private_key', String(reader.result ?? ''));
        };
        reader.readAsText(file);
    }

    function remove(e: FormEvent): void {
        e.preventDefault();
        if (
            !window.confirm(
                trans(
                    'Remove this GitHub App from ServerOS? Every workspace’s GitHub connection goes with it, and private repositories can’t be deployed until you set one up again.',
                ),
            )
        ) {
            return;
        }
        router.delete(onWorkspace(githubAppRoutes.destroy(workspace.slug)).url, { preserveScroll: true });
    }

    async function copy(text: string, what: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(what);
            setTimeout(() => setCopied(null), 1500);
        } catch {
            toast.error(trans('Couldn’t copy; select it and copy by hand.'));
        }
    }

    return (
        <>
            <Head title={trans('GitHub App')} />

            {app ? (
                <Tile
                    title={trans('GitHub App')}
                    description={
                        app.source === 'environment'
                            ? trans('This install’s GitHub App is set with GITHUB_APP_* in .env, so it’s changed there, not here.')
                            : trans('The app this install uses to read your repositories and hear about pushes. Every workspace here shares it.')
                    }
                    icon={GitBranch}
                    padded={false}
                >
                    <div className="ds-tile-rows">
                        <SettingsLine label={trans('App')}>
                            <p className="text-[13px]/5 md:pt-1.5">
                                {app.url ? (
                                    <a href={app.url} target="_blank" rel="noopener" className="font-medium underline decoration-(--ds-border-strong) underline-offset-2 hover:decoration-current">
                                        {app.name}
                                    </a>
                                ) : (
                                    <span className="font-medium">{app.name}</span>
                                )}
                                {app.owner ? <span className={muted}>{' ' + trans('owned by :owner', { owner: app.owner })}</span> : null}
                            </p>
                            {app.id ? <p className={muted}>{trans('App ID :id', { id: app.id })}</p> : null}
                        </SettingsLine>
                        <SettingsLine
                            label={trans('Connect your GitHub account')}
                            hint={trans(
                                'Install the app on your account or organisation and choose the repositories ServerOS may read. GitHub then asks you to authorize ServerOS, which confirms you manage that account.',
                            )}
                        >
                            <p className={cn(muted, 'md:pt-1.5')}>
                                {connected > 0
                                    ? trans('This workspace has :count connected. Manage them in Settings › General.', { count: String(connected) })
                                    : trans('This workspace hasn’t connected one yet.')}
                            </p>
                            <div className="flex flex-wrap gap-2">
                                <a href={connectHref} className={appButtonClasses('primary', 'sm')}>
                                    {connected > 0 ? trans('Connect another account') : trans('Connect GitHub')}
                                </a>
                                <Link href={backHref} className={appButtonClasses('quiet', 'sm')}>
                                    {trans('Back to settings')}
                                </Link>
                            </div>
                        </SettingsLine>
                        {app.source === 'settings' ? (
                            <SettingsLine label={trans('Remove')} hint={trans('Disconnects every workspace from GitHub. The app stays on GitHub until you delete it there.')}>
                                <form className="md:pt-0.5" onSubmit={remove}>
                                    <DangerButton label={trans('Remove GitHub App')} />
                                </form>
                            </SettingsLine>
                        ) : null}
                    </div>
                </Tile>
            ) : (
                <>
                    <Tile
                        title={trans('Set up GitHub')}
                        description={trans(
                            'ServerOS needs a GitHub App of its own to deploy private repositories and to deploy when you push. You make it once for this install, and every workspace here can use it.',
                        )}
                        icon={GitBranch}
                        padded={false}
                    >
                        <div className="ds-tile-rows">
                            <SettingsLine
                                label={trans('Name')}
                                hint={trans('What GitHub shows when it asks for access. It has to be unique on GitHub, 34 characters at most.')}
                                inputId="github-app-name"
                            >
                                <Input id="github-app-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={34} className="max-w-sm" />
                            </SettingsLine>
                            <SettingsLine
                                label={trans('Owner')}
                                hint={trans('Make it on the account that owns your repositories. If they’re in an organisation, pick it, so the app can be installed there.')}
                            >
                                <div className="ds-segments w-fit" role="group" aria-label={trans('Owner')}>
                                    <button type="button" className={cn('cursor-pointer', focusRing)} aria-pressed={owner === 'personal'} onClick={() => setOwner('personal')}>
                                        {trans('My account')}
                                    </button>
                                    <button type="button" className={cn('cursor-pointer', focusRing)} aria-pressed={owner === 'organisation'} onClick={() => setOwner('organisation')}>
                                        {trans('An organisation')}
                                    </button>
                                </div>
                                {owner === 'organisation' ? (
                                    <Input
                                        value={organisation}
                                        onChange={(e) => setOrganisation(e.target.value)}
                                        placeholder={trans('Organisation name, like acme')}
                                        aria-label={trans('Organisation name')}
                                        className="max-w-sm"
                                    />
                                ) : null}
                                <label className="flex items-start gap-2 text-[13px]/5">
                                    <Checkbox checked={anyone} onCheckedChange={(v) => setAnyone(v === true)} className="mt-0.5" aria-label={trans('Any GitHub account can install it')} />
                                    <span>
                                        {trans('Any GitHub account can install it')}
                                        <span className={cn(muted, 'block')}>
                                            {trans('Leave this off unless your repositories are spread over several accounts. Off, only the owner can install it.')}
                                        </span>
                                    </span>
                                </label>
                            </SettingsLine>
                            <SettingsLine
                                label={trans('Create it')}
                                hint={trans(
                                    'GitHub opens with the app filled in: its permissions and where to send you back. Check it, click Create GitHub App, and you’ll come straight back here.',
                                )}
                            >
                                <div className="flex flex-wrap items-center gap-3 md:pt-0.5">
                                    <AppButton size="sm" variant="primary" disabled={!canCreate} onClick={createOnGitHub}>
                                        {trans('Create on GitHub')}
                                    </AppButton>
                                    <button
                                        type="button"
                                        className={cn(
                                            'cursor-pointer rounded-md text-[13px]/5 text-(--ds-text-muted) underline decoration-(--ds-border-strong) underline-offset-2 hover:text-(--ds-text)',
                                            focusRing,
                                        )}
                                        onClick={() => setShowManual(!showManual)}
                                    >
                                        {showManual ? trans('Hide the steps') : trans('Or set it up by hand')}
                                    </button>
                                </div>
                                <p className={muted}>
                                    {webhooks
                                        ? trans('GitHub sends pushes to :url, so deploy on push needs this panel reachable from the internet. Private repositories deploy either way.', {
                                              url: urls.webhook,
                                          })
                                        : trans(
                                              'This panel’s address (:url) isn’t reachable from the internet, and GitHub won’t send webhooks to it. The app is made without one: private repositories deploy, but not on push.',
                                              { url: urls.homepage },
                                          )}
                                </p>
                            </SettingsLine>
                        </div>
                    </Tile>

                    <form ref={manifestForm} action={manifestAction} method="post" className="hidden">
                        <input type="hidden" name="manifest" value={manifestJson} />
                    </form>

                    {showManual ? (
                        <Tile
                            title={trans('Set it up by hand')}
                            description={trans('For when you’d rather make the app yourself. It’s the same app the button makes.')}
                            icon={Key}
                            padded={false}
                        >
                            <div className="ds-tile-rows">
                                <SettingsLine label={trans('1. Start a new app')}>
                                    <p className="text-[13px]/5 md:pt-1.5">
                                        {trans('On GitHub, open Settings › Developer settings › GitHub Apps › New GitHub App. For an organisation, start from its settings instead.')}
                                    </p>
                                    <div>
                                        <a href={newAppUrl} target="_blank" rel="noopener" className={appButtonClasses('secondary', 'sm')}>
                                            {trans('Open GitHub')}
                                        </a>
                                    </div>
                                </SettingsLine>
                                <SettingsLine
                                    label={trans('2. Fill in these')}
                                    hint={
                                        webhooks
                                            ? trans(
                                                  'Give it any name. Under Identifying and authorizing users, tick Request user authorization (OAuth) during installation. Keep the webhook active.',
                                              )
                                            : trans(
                                                  'Give it any name. Under Identifying and authorizing users, tick Request user authorization (OAuth) during installation. Under Webhook, untick Active: GitHub can’t reach this panel.',
                                              )
                                    }
                                >
                                    {values.map((item) => {
                                        const Icon = copied === item.key ? Check : Copy;
                                        return (
                                            <div key={item.key} className="flex flex-col gap-1">
                                                <span className="text-xs/4 text-(--ds-text-muted)">{item.label}</span>
                                                <div className="flex items-center gap-1.5">
                                                    <code className={code}>{item.value}</code>
                                                    <button type="button" className={copyButton} aria-label={trans('Copy :what', { what: item.label })} onClick={() => void copy(item.value, item.key)}>
                                                        <Icon className="size-3.5" />
                                                    </button>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </SettingsLine>
                                <SettingsLine label={trans('3. Permissions and events')}>
                                    <ul className="flex flex-col gap-1 text-[13px]/5 md:pt-1.5">
                                        <li>{trans('Repository permissions: Contents and Pull requests set to Read and write. Metadata stays Read-only.')}</li>
                                        {owner === 'organisation' ? <li>{trans('Organization permissions: Members set to Read-only, so the panel can confirm an organisation owner.')}</li> : null}
                                        {webhooks ? <li>{trans('Subscribe to events: Push and Pull request.')}</li> : null}
                                        <li>
                                            {trans(
                                                'Where can this app be installed: Only on this account, unless your repositories are spread over several. Then click Create GitHub App.',
                                            )}
                                        </li>
                                    </ul>
                                </SettingsLine>
                                <SettingsLine
                                    label={trans('4. Copy its keys here')}
                                    hint={trans(
                                        'On the app’s page: the App ID and Client ID are at the top. Click Generate a new client secret, then Generate a private key, which downloads a .pem file.',
                                    )}
                                >
                                    <form className="flex flex-col gap-3" onSubmit={save}>
                                        <div className="grid gap-3 sm:grid-cols-2">
                                            <label className="flex flex-col gap-1">
                                                <span className="text-xs/4 text-(--ds-text-muted)">{trans('App ID')}</span>
                                                <Input value={form.data.app_id} onChange={(e) => form.setData('app_id', e.target.value)} inputMode="numeric" autoComplete="off" placeholder="123456" />
                                                <InputError message={form.errors.app_id} />
                                            </label>
                                            <label className="flex flex-col gap-1">
                                                <span className="text-xs/4 text-(--ds-text-muted)">{trans('Client ID')}</span>
                                                <Input value={form.data.client_id} onChange={(e) => form.setData('client_id', e.target.value)} autoComplete="off" placeholder="Iv23li…" />
                                                <InputError message={form.errors.client_id} />
                                            </label>
                                        </div>
                                        <label className="flex flex-col gap-1">
                                            <span className="text-xs/4 text-(--ds-text-muted)">{trans('Client secret')}</span>
                                            <Input value={form.data.client_secret} onChange={(e) => form.setData('client_secret', e.target.value)} type="password" autoComplete="off" />
                                            <InputError message={form.errors.client_secret} />
                                        </label>
                                        <label className="flex flex-col gap-1">
                                            <span className="text-xs/4 text-(--ds-text-muted)">{trans('Private key')}</span>
                                            <textarea
                                                value={form.data.private_key}
                                                onChange={(e) => form.setData('private_key', e.target.value)}
                                                rows={4}
                                                spellCheck="false"
                                                autoComplete="off"
                                                className={textarea}
                                                placeholder="-----BEGIN RSA PRIVATE KEY-----"
                                            />
                                            <span className={muted}>
                                                {trans('Paste it, or choose the .pem file:')}
                                                <input
                                                    type="file"
                                                    accept=".pem,application/x-pem-file,text/plain"
                                                    className="mt-1 block text-[12px]/5 file:mr-2 file:cursor-pointer file:rounded-md file:border file:border-(--ds-border) file:bg-(--ds-field) file:px-2 file:py-1 file:text-[12px] file:text-(--ds-text)"
                                                    onChange={readKey}
                                                />
                                            </span>
                                            <InputError message={form.errors.private_key} />
                                        </label>
                                        {webhooks ? (
                                            <label className="flex flex-col gap-1">
                                                <span className="text-xs/4 text-(--ds-text-muted)">{trans('Webhook secret')}</span>
                                                <Input value={form.data.webhook_secret} onChange={(e) => form.setData('webhook_secret', e.target.value)} autoComplete="off" />
                                                <span className={muted}>{trans('The one you gave GitHub in step 2. We made this one up for you.')}</span>
                                                <InputError message={form.errors.webhook_secret} />
                                            </label>
                                        ) : null}
                                        <div>
                                            <SubmitButton label={trans('Check and save')} busyLabel={trans('Checking with GitHub…')} processing={form.processing} />
                                        </div>
                                    </form>
                                </SettingsLine>
                            </div>
                        </Tile>
                    ) : null}
                </>
            )}
        </>
    );
}
