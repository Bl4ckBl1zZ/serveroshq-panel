/** resources/js/pages/workspace/settings/LogStorage.vue */
import { Check } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import AppButton from '@/ui/components/workspace/AppButton';
import DangerButton from '@/ui/components/workspace/DangerButton';
import SettingsLine from '@/ui/components/workspace/SettingsLine';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import Tile from '@/ui/components/workspace/Tile';
import ToggleSwitch from '@/ui/components/workspace/ToggleSwitch';
import { licenseSettingsPath, useSelfHosted } from '@/ui/composables/useSelfHosted';
import { useUpgradeLink } from '@/ui/composables/useUpgradeLink';
import { appButtonClasses } from '@/ui/lib/appButton';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Head, Link, router, useForm, usePage } from '@/ui/lib/inertia';
import { SolarCopy as Copy, SolarDatabase as Database } from '@/ui/lib/solarIcons';
import { timeAgo } from '@/ui/lib/timeAgo';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import logStorageRoutes from '@/ui/routes/workspace/settings/log-storage';
import type { Workspace } from '@/ui/types';

type Props = {
    workspace: Workspace;
    canManage: boolean;
    planAllows: boolean;
    egressIp: string | null;
    retentionDays: number;
    store: {
        host: string;
        port: number;
        database: string;
        username: string;
        hasPassword: boolean;
        enabled: boolean;
        prune: boolean;
        status: 'ok' | 'unreachable';
        lastError: string | null;
        lastOkAt: string | null;
    } | null;
};

type Action = 'test' | 'enable' | 'disable' | 'remove';

/** v-model.number: a number when it parses, the raw text otherwise. */
function asNumber(value: string): number | string {
    const n = parseFloat(value);
    return Number.isNaN(n) ? value : n;
}

export default function LogStorage({ workspace, canManage, planAllows, egressIp, retentionDays, store }: Props) {
    const upgrade = useUpgradeLink();
    const selfHosted = useSelfHosted();

    const form = useForm<{ host: string; port: number | string; database: string; username: string; password: string; prune: boolean }>({
        host: store?.host ?? '',
        port: store?.port ?? 5432,
        database: store?.database ?? '',
        username: store?.username ?? '',
        password: '',
        prune: store?.prune ?? true,
    });

    const editable = canManage && planAllows;

    const keepsPassword =
        !!store?.hasPassword &&
        form.data.host
            .trim()
            .replace(/^\[|\]$/g, '')
            .toLowerCase() === store.host &&
        Number(form.data.port) === store.port &&
        form.data.username.trim() === store.username;

    function save(e: FormEvent): void {
        e.preventDefault();
        form.put(onWorkspace(logStorageRoutes.update(workspace.slug)).url, {
            preserveScroll: true,
            onSuccess: () => {
                form.setData('password', '');
                form.setDefaults();
            },
        });
    }

    const page = usePage<{ errors: Record<string, string | undefined> }>();
    const connectionError = page.props.errors.connection;

    const [busy, setBusy] = useState<Action | null>(null);

    const [tested, setTested] = useState(false);
    useWatch(JSON.stringify(form.data), () => setTested(false));

    function send(action: Action, onSuccess?: () => void): void {
        form.clearErrors();
        setTested(false);
        const options = {
            preserveScroll: true,
            onStart: () => setBusy(action),
            onFinish: () => setBusy(null),
            onError: (errors: Record<string, string>) => form.setError(errors as Parameters<typeof form.setError>[0]),
            onSuccess,
        };
        if (action === 'remove') {
            router.delete(onWorkspace(logStorageRoutes.destroy(workspace.slug)).url, options);
        } else if (action === 'test') {
            const { prune: _prune, ...connection } = form.data;
            router.post(onWorkspace(logStorageRoutes.test(workspace.slug)).url, connection, options);
        } else {
            const route = action === 'enable' ? logStorageRoutes.enable(workspace.slug) : logStorageRoutes.disable(workspace.slug);
            router.post(onWorkspace(route).url, {}, options);
        }
    }

    const [confirming, setConfirming] = useState<'disable' | 'remove' | null>(null);
    const [dialogKind, setDialogKind] = useState<'disable' | 'remove'>('disable');

    function ask(kind: 'disable' | 'remove'): void {
        setDialogKind(kind);
        setConfirming(kind);
    }

    function confirm(e: FormEvent): void {
        e.preventDefault();
        if (confirming) {
            send(confirming, () => setConfirming(null));
        }
    }

    const paused = Boolean(store?.enabled) && !planAllows;

    const status = paused
        ? { label: trans('Paused'), tone: 'bg-(--ds-amber-bg) text-(--ds-amber)' }
        : !store?.enabled
          ? { label: trans('Off'), tone: 'bg-(--ds-active) text-(--ds-text-muted)' }
          : store.status === 'ok'
            ? { label: trans('Working'), tone: 'bg-(--ds-green-bg) text-(--ds-green)' }
            : { label: trans('Can’t reach it'), tone: 'bg-(--ds-red-bg) text-(--ds-red)' };

    const statusHint = (() => {
        if (!store) {
            return selfHosted ? trans('Not set up. Logs are kept in this panel’s database.') : trans('Not set up. Logs are kept by ServerOS.');
        }
        if (!store.enabled) {
            return selfHosted ? trans('Off. New lines go to this panel’s database.') : trans('Off. New lines go to ServerOS’s storage.');
        }
        if (paused) {
            return selfHosted
                ? trans('Paused while the workspace has no license for it. New lines go to this panel’s database.')
                : trans('Paused while the workspace’s plan doesn’t include it. New lines go to ServerOS’s storage.');
        }
        if (store.status === 'unreachable') {
            return trans('ServerOS can’t reach it right now.');
        }
        return store.lastOkAt ? trans('New lines go to your database. Last worked :when.', { when: timeAgo(store.lastOkAt) }) : trans('New lines go to your database.');
    })();

    const [copied, setCopied] = useState(false);
    async function copyIp(): Promise<void> {
        try {
            await navigator.clipboard.writeText(egressIp ?? '');
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
        } catch {
            // nothing to do
        }
    }

    const IpIcon = copied ? Check : Copy;

    return (
        <>
            <Head title={trans('Log storage')} />

            <form className="flex flex-col gap-5" onSubmit={save}>
                {!planAllows ? (
                    <div className="ds-tile flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                        <p className="max-w-xl text-[13px]/5 text-(--ds-text-secondary)">
                            {selfHosted
                                ? paused
                                    ? trans(
                                          'This workspace’s license doesn’t include your own log storage any more, so new lines go to this panel’s database. Lines already in your database stay there. Add a license that includes it and new lines go to your database again.',
                                      )
                                    : trans('Keeping logs in a Postgres database you own needs a ServerOS license.')
                                : paused
                                  ? trans(
                                        'Your plan doesn’t include your own log storage any more, so new lines go to ServerOS’s storage, with its daily limit. Lines already in your database stay there. Choose a plan that includes it and new lines go to your database again.',
                                    )
                                  : trans('Keeping logs in a Postgres database you own isn’t included in this workspace’s plan.')}
                        </p>
                        {selfHosted ? (
                            <Link href={licenseSettingsPath()} className={appButtonClasses('primary', 'sm')}>
                                {trans('Add a license')}
                            </Link>
                        ) : upgrade ? (
                            <Link href={upgrade.href} className={appButtonClasses('primary', 'sm')}>
                                {trans('See plans')}
                            </Link>
                        ) : null}
                    </div>
                ) : null}

                <Tile
                    title={trans('Log storage')}
                    description={
                        selfHosted
                            ? trans('Keep your logs in a Postgres database you own, instead of this panel’s.')
                            : trans('Keep your logs in a Postgres database you own, instead of ours.')
                    }
                    icon={Database}
                    padded={false}
                    actions={
                        <>
                            <span className={cn('rounded-full px-2 py-px text-[11.5px]/4 font-medium', status.tone)}>{status.label}</span>
                            {canManage && store ? (
                                store.enabled ? (
                                    <AppButton size="sm" disabled={busy !== null} onClick={() => ask('disable')}>
                                        {trans('Turn off')}
                                    </AppButton>
                                ) : (
                                    <AppButton
                                        size="sm"
                                        variant="primary"
                                        disabled={!editable || form.isDirty || busy !== null}
                                        title={form.isDirty ? trans('Save your changes first.') : undefined}
                                        onClick={() => send('enable')}
                                    >
                                        {busy === 'enable' ? trans('Turning on…') : trans('Turn on')}
                                    </AppButton>
                                )
                            ) : null}
                        </>
                    }
                    footer={
                        canManage ? (
                            <>
                                {store && !store.enabled ? (
                                    <AppButton size="sm" variant="quiet" className="mr-auto" disabled={busy !== null} onClick={() => ask('remove')}>
                                        {trans('Remove')}
                                    </AppButton>
                                ) : null}
                                <AppButton size="sm" disabled={!editable || busy !== null || !form.data.host} onClick={() => send('test', () => setTested(true))}>
                                    {busy === 'test' ? trans('Testing…') : trans('Test connection')}
                                </AppButton>
                                {tested ? (
                                    <span className="text-[13px]/5 text-(--ds-green)" role="status">
                                        {trans('Connected. It’s ready to use.')}
                                    </span>
                                ) : null}
                                <SubmitButton
                                    label={trans('Save')}
                                    busyLabel={trans('Saving…')}
                                    done={form.recentlySuccessful}
                                    processing={form.processing}
                                    disabled={!editable || !form.isDirty}
                                />
                            </>
                        ) : undefined
                    }
                >
                    <fieldset disabled={!editable} className={cn(!editable && 'opacity-60')}>
                        <legend className="sr-only">{trans('Connection')}</legend>
                        <div className="ds-tile-rows">
                            <SettingsLine label={trans('Status')} hint={statusHint}>
                                {store?.enabled && store.status === 'unreachable' ? <p className="text-[13px]/5 text-(--ds-red)">{store.lastError}</p> : null}
                                <InputError message={connectionError} />
                            </SettingsLine>

                            <SettingsLine label={trans('Host')} hint={trans('Its address on the internet, and the port.')} inputId="log-host">
                                <div className="flex max-w-xl gap-2">
                                    <Input
                                        id="log-host"
                                        value={form.data.host}
                                        onChange={(e) => form.setData('host', e.target.value)}
                                        className="min-w-0 grow font-ui-mono md:text-[13px]"
                                        placeholder="db.example.com"
                                        spellCheck="false"
                                        autoComplete="off"
                                        maxLength={253}
                                    />
                                    <Input
                                        value={form.data.port}
                                        onChange={(e) => form.setData('port', asNumber(e.target.value))}
                                        type="number"
                                        min="1"
                                        max="65535"
                                        className="w-24 font-ui-mono md:text-[13px]"
                                        aria-label={trans('Port')}
                                    />
                                </div>
                                <InputError message={form.errors.host || form.errors.port} />
                            </SettingsLine>

                            <SettingsLine label={trans('Database')} inputId="log-database">
                                <Input
                                    id="log-database"
                                    value={form.data.database}
                                    onChange={(e) => form.setData('database', e.target.value)}
                                    className="max-w-md font-ui-mono md:text-[13px]"
                                    placeholder="serveros_logs"
                                    spellCheck="false"
                                    autoComplete="off"
                                    maxLength={63}
                                />
                                <InputError message={form.errors.database} />
                            </SettingsLine>

                            <SettingsLine label={trans('User')} hint={trans('It needs CREATE on the public schema.')} inputId="log-username">
                                <Input
                                    id="log-username"
                                    value={form.data.username}
                                    onChange={(e) => form.setData('username', e.target.value)}
                                    className="max-w-md font-ui-mono md:text-[13px]"
                                    spellCheck="false"
                                    autoComplete="off"
                                    maxLength={63}
                                />
                                <InputError message={form.errors.username} />
                            </SettingsLine>

                            <SettingsLine
                                label={trans('Password')}
                                hint={keepsPassword ? trans('Saved. Leave it blank to keep it.') : store?.hasPassword ? trans('Enter it again for a new host, port or user.') : undefined}
                                inputId="log-password"
                            >
                                <Input
                                    id="log-password"
                                    value={form.data.password}
                                    onChange={(e) => form.setData('password', e.target.value)}
                                    type="password"
                                    className="max-w-md"
                                    autoComplete="new-password"
                                    maxLength={200}
                                    placeholder={keepsPassword ? '••••••••' : ''}
                                />
                                <InputError message={form.errors.password} />
                            </SettingsLine>

                            <SettingsLine
                                label={trans('Old lines')}
                                hint={
                                    form.data.prune
                                        ? selfHosted
                                            ? trans('Delete lines after :days days, like this panel does.', { days: String(retentionDays) })
                                            : trans('Delete lines after :days days, like the plan.', { days: String(retentionDays) })
                                        : trans('Keep them. Deleting old lines is up to you.')
                                }
                            >
                                <div className="flex h-9 items-center gap-3">
                                    <ToggleSwitch value={form.data.prune} onValueChange={(v) => form.setData('prune', v)} label={trans('Delete old lines')} />
                                    <span className="text-[13px]/5 text-(--ds-text-muted)">{form.data.prune ? trans('Delete') : trans('Keep')}</span>
                                </div>
                            </SettingsLine>

                            {egressIp ? (
                                <SettingsLine label={trans('Allow this address')} hint={trans('ServerOS connects from here. Let it through your firewall on the port above.')}>
                                    <button
                                        type="button"
                                        className="flex h-9 w-fit cursor-pointer items-center gap-2 font-ui-mono text-[13px] hover:text-(--ds-text) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring)"
                                        title={trans('Copy')}
                                        onClick={() => void copyIp()}
                                    >
                                        {egressIp}
                                        <IpIcon className="size-3.5 text-(--ds-text-faint)" />
                                    </button>
                                </SettingsLine>
                            ) : null}
                        </div>
                    </fieldset>

                    <div className="flex flex-col gap-1.5 border-t border-(--ds-divider) px-5 py-3 text-[12.5px]/5 text-(--ds-text-muted)">
                        <p>
                            {selfHosted
                                ? trans(
                                      'Once it’s on, new lines are written to your database and never to this panel’s. Lines you already have stay in the panel until they’re :days days old. The daily line allowance doesn’t apply.',
                                      { days: String(retentionDays) },
                                  )
                                : trans(
                                      'Once it’s on, new lines are written to your database and never to ours. Lines you already have stay with us until the plan’s retention removes them. The daily line allowance doesn’t apply.',
                                  )}
                        </p>
                        <p>
                            {trans(
                                'You need Postgres 13 or newer, reachable over SSL, and a user that can CREATE in the public schema. ServerOS makes two tables there: log_entries and log_counts.',
                            )}
                        </p>
                    </div>
                </Tile>
            </form>

            <Dialog open={confirming !== null} onOpenChange={(open) => !open && setConfirming(null)}>
                <DialogContent className="workspace-panel ds-modal gap-0 p-0 font-ui text-foreground sm:max-w-md">
                    <div className="flex flex-col gap-1 p-5">
                        <DialogTitle className="text-base/6 font-semibold">{dialogKind === 'remove' ? trans('Remove the connection?') : trans('Turn off your log storage?')}</DialogTitle>
                        <DialogDescription className="text-[13px]/5 text-(--ds-text-muted)">
                            {dialogKind === 'remove'
                                ? trans('ServerOS forgets how to reach it. Lines already in that database stay there.')
                                : selfHosted
                                  ? trans(
                                        'New lines go back to this panel’s database. Lines already in your database stay there, but the panel can’t show them until you turn it on again.',
                                    )
                                  : trans(
                                        'New lines go back to ServerOS’s storage. Lines already in your database stay there, but ServerOS can’t show them until you turn it on again.',
                                    )}
                        </DialogDescription>
                    </div>
                    <div className="flex items-center justify-end gap-2 border-t border-(--ds-border) px-4 py-3">
                        <AppButton size="sm" variant="quiet" onClick={() => setConfirming(null)}>
                            {trans('Cancel')}
                        </AppButton>
                        <form onSubmit={confirm}>
                            <DangerButton
                                label={dialogKind === 'remove' ? trans('Remove') : trans('Turn off')}
                                busyLabel={dialogKind === 'remove' ? trans('Removing…') : trans('Turning off…')}
                                processing={busy === 'disable' || busy === 'remove'}
                                error={connectionError}
                            />
                        </form>
                    </div>
                </DialogContent>
            </Dialog>
        </>
    );
}
