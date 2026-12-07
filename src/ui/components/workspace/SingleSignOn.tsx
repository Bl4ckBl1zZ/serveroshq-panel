/** resources/js/components/workspace/SingleSignOn.vue */
import { Check, Plus, X } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import { Input } from '@/ui/components/ui/input';
import AppButton from '@/ui/components/workspace/AppButton';
import PickerMenu from '@/ui/components/workspace/PickerMenu';
import type { PickerOption } from '@/ui/components/workspace/PickerMenu';
import ToggleSwitch from '@/ui/components/workspace/ToggleSwitch';
import { appButtonClasses } from '@/ui/lib/appButton';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router, useForm } from '@/ui/lib/inertia';
import { SolarCopy as Copy, SolarKeyRound as KeyRound } from '@/ui/lib/solarIcons';
import { timeAgo } from '@/ui/lib/timeAgo';
import { toast } from '@/ui/lib/toast';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';
import type { Sso, SsoConnection, SsoMapping } from './sso';
import SsoConnectionDialog from './SsoConnectionDialog';

const pill = {
    on: 'bg-(--ds-green-bg) text-(--ds-green)',
    off: 'bg-(--ds-hover) text-(--ds-text-muted)',
    waiting: 'bg-(--ds-amber-bg) text-(--ds-amber)',
};

function status(c: SsoConnection): { label: string; tone: keyof typeof pill } {
    if (!c.configured) return { label: trans('Not set up yet'), tone: 'waiting' };
    if (!c.testedAt) return { label: trans('Not tested'), tone: 'waiting' };
    return c.enabled ? { label: trans('On'), tone: 'on' } : { label: trans('Off'), tone: 'off' };
}

function enabledOf(connections: SsoConnection[]): Record<string, boolean> {
    return Object.fromEntries(connections.map((c) => [c.uid, c.enabled]));
}

function changeMapping(mapping: SsoMapping, role: string): void {
    router.put(
        workspacePath(`/settings/sso/role-mappings/${mapping.id}`),
        { role },
        {
            preserveScroll: true,
            onError: (errors) => {
                if (errors.role) toast.error(errors.role);
            },
        },
    );
}

function removeMapping(mapping: SsoMapping): void {
    router.delete(workspacePath(`/settings/sso/role-mappings/${mapping.id}`), {
        preserveScroll: true,
    });
}

const row = 'ds-tile-row flex flex-col gap-2 px-5 py-3.5';
const muted = 'text-[13px]/5 text-(--ds-text-muted)';

export default function SingleSignOn({ sso, workspaceName }: { sso: Sso; workspaceName: string }) {
    const connections = sso.connections;

    const [dialogOpen, setDialogOpen] = useState(false);
    const [editing, setEditing] = useState<string | null>(null);
    const [enabled, setEnabled] = useState<Record<string, boolean>>(() => enabledOf(sso.connections));
    const [enabledError, setEnabledError] = useState<Record<string, string>>({});
    const [requireSso, setRequireSso] = useState(sso.requireSso);
    const [requireError, setRequireError] = useState<string | null>(null);
    const [copied, setCopied] = useState<string | null>(null);
    const [testDismissed, setTestDismissed] = useState(false);
    const mappingForm = useForm({ group: '', role: 'member' });

    useWatch(sso, (value) => {
        setEnabled(enabledOf(value.connections));
        setRequireSso(value.requireSso);
    });

    const editingConnection = connections.find((c) => c.uid === editing) ?? null;

    function add(): void {
        setEditing(null);
        setDialogOpen(true);
    }

    function edit(connection: SsoConnection): void {
        setEditing(connection.uid);
        setDialogOpen(true);
    }

    function saveEnabled(connection: SsoConnection, value: boolean): void {
        setEnabled((current) => ({ ...current, [connection.uid]: value }));
        setEnabledError({});
        router.put(
            workspacePath(`/settings/sso/${connection.uid}/enabled`),
            { enabled: value },
            {
                preserveScroll: true,
                onError: (errors) => {
                    setEnabledError({ [connection.uid]: errors.enabled ?? '' });
                    setEnabled((current) => ({ ...current, [connection.uid]: connection.enabled }));
                },
            },
        );
    }

    const unserved = sso.domains.filter((d) => d.connection === null).map((d) => d.domain);

    const roleOptions: PickerOption<string>[] = [
        { value: 'admin', label: trans('Admin') },
        ...(sso.hasStaffRoles
            ? [
                  { value: 'member', label: trans('Member') },
                  { value: 'viewer', label: trans('Viewer') },
              ]
            : []),
        ...(sso.hasCustomRoles
            ? sso.customRoles.map((role) => ({
                  value: `custom:${role.id}`,
                  label: role.name,
                  hint: trans('Your role'),
              }))
            : []),
    ];

    function addMapping(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        mappingForm.post(workspacePath('/settings/sso/role-mappings'), {
            preserveScroll: true,
            onSuccess: () => mappingForm.reset('group'),
        });
    }

    function saveRequire(value: boolean): void {
        setRequireSso(value);
        setRequireError(null);
        router.put(
            workspacePath('/settings/require-sso'),
            { require: value },
            {
                preserveScroll: true,
                onError: (errors) => {
                    setRequireError(errors.require ?? null);
                    setRequireSso(sso.requireSso);
                },
            },
        );
    }

    const canRequire = connections.some((c) => c.enabled && c.testedAt);

    async function copy(text: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(text);
            setTimeout(() => setCopied(null), 1500);
        } catch {
            toast.error(trans('Couldn’t copy; select it and copy by hand.'));
        }
    }

    const test = testDismissed ? null : sso.test;
    const testConnection = connections.find((c) => c.uid === test?.connection)?.name;
    const StartUrlIcon = copied === sso.startUrl ? Check : Copy;

    return (
        <section id="single-sign-on" className="flex scroll-mt-6 flex-col gap-3" aria-labelledby="single-sign-on-heading">
            <div className="flex flex-col gap-0.5">
                <h2 id="single-sign-on-heading" className="text-[15px]/6 font-semibold tracking-[-0.01em]">
                    {trans('Single sign-on')}
                </h2>
                <p className={muted}>
                    {trans('Let your team sign in to :name through your identity provider, like Okta or Microsoft Entra ID, over SAML or OpenID Connect.', {
                        name: workspaceName,
                    })}
                </p>
            </div>

            <div className="flex flex-col gap-3">
                {!sso.verifiedDomains.length ? (
                    <p className="rounded-lg bg-(--ds-amber-bg) px-3.5 py-2.5 text-[13px]/5 text-(--ds-amber)">
                        {trans('Verify your company’s email domain first. Only emails on verified domains can sign in with SSO.') + ' '}
                        <a href="#verified-domains" className="underline underline-offset-2">
                            {trans('Verify a domain')}
                        </a>
                    </p>
                ) : null}

                {!connections.length ? (
                    <div className="ds-tile flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                        <div className="flex min-w-0 items-center gap-3">
                            <KeyRound className="size-4 shrink-0 text-(--ds-text-muted)" strokeWidth={1.75} />
                            <span className={muted}>{trans('No SSO connection yet.')}</span>
                        </div>
                        <AppButton size="sm" variant="primary" onClick={add}>
                            {trans('Set up SSO')}
                        </AppButton>
                    </div>
                ) : (
                    <div className="ds-tile ds-tile-rows flex flex-col">
                        {connections.map((connection) => {
                            const state = status(connection);
                            const on = enabled[connection.uid] ?? connection.enabled;
                            return (
                                <div key={connection.uid} className={row}>
                                    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                                        <span className="text-[13.5px]/5 font-medium">{connection.name}</span>
                                        <span className="rounded-full bg-(--ds-hover) px-2 py-px font-ui-mono text-[11px]/4 text-(--ds-text-muted)">
                                            {connection.type === 'saml' ? 'SAML' : 'OIDC'}
                                        </span>
                                        <span className={cn('rounded-full px-2 py-px text-[11.5px]/4 font-medium', pill[state.tone])}>{state.label}</span>
                                        <div className="ml-auto flex items-center gap-1.5">
                                            {connection.configured ? (
                                                <a href={connection.testUrl} className={appButtonClasses('quiet', 'xs')}>
                                                    {trans('Test sign-in')}
                                                </a>
                                            ) : null}
                                            <AppButton size="xs" onClick={() => edit(connection)}>
                                                {trans('Edit')}
                                            </AppButton>
                                            <ToggleSwitch
                                                value={on}
                                                className="ml-1.5"
                                                label={trans('Sign in with :name', { name: connection.name })}
                                                disabled={!on && !connection.configured}
                                                onValueChange={(value) => saveEnabled(connection, value)}
                                            />
                                        </div>
                                    </div>
                                    <p className="text-[12.5px]/5 text-(--ds-text-faint)" suppressHydrationWarning>
                                        {!connection.configured
                                            ? trans('Fill in its details with Edit, then run a test sign-in.')
                                            : `${connection.domainNames.length ? connection.domainNames.join(', ') : trans('No domains yet')} · ${
                                                  connection.members === 1 ? trans('1 person') : trans(':count people', { count: String(connection.members) })
                                              } · ${trans('Last used :when', { when: timeAgo(connection.lastUsedAt) })}`}
                                    </p>
                                    <InputError message={enabledError[connection.uid] || undefined} />
                                </div>
                            );
                        })}

                        <div className="ds-tile-row flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                            {unserved.length ? (
                                <span className="text-[12.5px]/5 text-(--ds-amber)">
                                    {trans('No connection signs in :domains yet. Add it to one with Edit.', { domains: unserved.join(', ') })}
                                </span>
                            ) : (
                                <span className="text-[12.5px]/5 text-(--ds-text-faint)">{trans('Each connection signs in the domains you give it.')}</span>
                            )}
                            <AppButton size="xs" onClick={add}>
                                <Plus className="size-3.5" strokeWidth={1.75} />
                                {trans('Add connection')}
                            </AppButton>
                        </div>
                    </div>
                )}

                {test ? (
                    <div className="ds-tile ds-tile-rows flex flex-col">
                        <div className={row}>
                            <div className="flex items-center justify-between gap-3">
                                <span className={cn('text-[13px]/5 font-medium', test.ok ? 'text-(--ds-green)' : 'text-(--ds-red)')}>
                                    {testConnection
                                        ? test.ok
                                            ? trans('Test sign-in with :name worked', { name: testConnection })
                                            : trans('Test sign-in with :name didn’t work', { name: testConnection })
                                        : test.ok
                                          ? trans('Test sign-in worked')
                                          : trans('Test sign-in didn’t work')}
                                </span>
                                <button
                                    type="button"
                                    className="cursor-pointer text-(--ds-text-faint) hover:text-(--ds-text)"
                                    title={trans('Dismiss')}
                                    onClick={() => setTestDismissed(true)}
                                >
                                    <X className="size-3.5" strokeWidth={1.75} />
                                </button>
                            </div>
                            {!test.ok ? (
                                <>
                                    <p className="text-[13px]/5">{test.error}</p>
                                    {test.detail ? <p className="font-ui-mono text-[12px]/5 break-all text-(--ds-text-muted)">{test.detail}</p> : null}
                                </>
                            ) : (
                                <>
                                    <p className="text-[12.5px]/5 text-(--ds-text-faint)">
                                        {trans('Here’s what your identity provider sent. Nothing was changed and nobody was added.')}
                                    </p>
                                    <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-[13px]/5">
                                        <dt className="text-(--ds-text-muted)">{trans('Email')}</dt>
                                        <dd className="font-ui-mono text-[12.5px] break-all">
                                            {test.email}
                                            {!test.domainVerified ? (
                                                <span className="ml-1 font-ui text-(--ds-amber)">{trans('(not on a domain this connection signs in)')}</span>
                                            ) : null}
                                        </dd>
                                        <dt className="text-(--ds-text-muted)">{trans('Name')}</dt>
                                        <dd>{test.name || trans('None sent')}</dd>
                                        <dt className="text-(--ds-text-muted)">{trans('Subject')}</dt>
                                        <dd className="font-ui-mono text-[12.5px] break-all">{test.subject}</dd>
                                        <dt className="text-(--ds-text-muted)">{trans('Groups')}</dt>
                                        <dd className="flex flex-wrap gap-1">
                                            {(test.groups ?? []).map((group) => (
                                                <span key={group} className="rounded-md bg-(--ds-hover) px-1.5 py-px font-ui-mono text-[12px]/5">
                                                    {group}
                                                </span>
                                            ))}
                                            {!test.groups?.length ? <span className="text-(--ds-text-faint)">{trans('None sent')}</span> : null}
                                        </dd>
                                        {test.encrypted !== undefined ? (
                                            <>
                                                <dt className="text-(--ds-text-muted)">{trans('Encrypted')}</dt>
                                                <dd>{test.encrypted ? trans('Yes') : trans('No')}</dd>
                                            </>
                                        ) : null}
                                        <dt className="text-(--ds-text-muted)">{trans('Would join as')}</dt>
                                        <dd>{test.role}</dd>
                                    </dl>
                                    {test.received?.length ? (
                                        <p className="font-ui-mono text-[11.5px]/4 break-all text-(--ds-text-faint)">
                                            {trans('Received: :names', { names: test.received.join(', ') })}
                                        </p>
                                    ) : null}
                                </>
                            )}
                        </div>
                    </div>
                ) : null}

                {connections.length ? (
                    <div className="ds-tile flex flex-col">
                        <div className={row}>
                            <span className="text-[13.5px]/5 font-medium">{trans('Sign-in link')}</span>
                            <button
                                type="button"
                                className="flex cursor-pointer items-center gap-1.5 self-start text-left font-ui-mono text-[12.5px]/5 break-all text-(--ds-text-secondary) hover:text-(--ds-text)"
                                title={trans('Copy')}
                                onClick={() => void copy(sso.startUrl)}
                            >
                                {sso.startUrl}
                                <StartUrlIcon className="size-3 shrink-0 text-(--ds-text-faint)" strokeWidth={1.75} />
                            </button>
                            <span className="text-[12.5px]/5 text-(--ds-text-faint)">
                                {connections.length > 1
                                    ? trans('Share it with your team: it asks which connection to use. Continue with SSO on the sign-in page picks one from their email.')
                                    : trans('Share it with your team, or let them use Continue with SSO on the sign-in page.')}
                            </span>
                        </div>
                    </div>
                ) : null}

                {connections.length ? (
                    <>
                        <div className="mt-2 flex flex-col gap-0.5">
                            <span className="text-[13.5px]/5 font-medium">{trans('Roles from groups')}</span>
                            <span className={muted}>{trans('For every connection, and SCIM. Someone in more than one group gets the most powerful role.')}</span>
                        </div>
                        <div className="ds-tile flex flex-col gap-3 px-5 py-3.5">
                            {sso.mappings.length ? (
                                <ul className="flex flex-col divide-y divide-(--ds-divider) rounded-lg border border-(--ds-border)">
                                    {sso.mappings.map((mapping) => (
                                        <li key={mapping.id} className="flex flex-wrap items-center gap-3 px-3.5 py-2">
                                            <span className="min-w-0 grow basis-40 truncate font-ui-mono text-[12.5px]/5" title={mapping.group}>
                                                {mapping.group}
                                            </span>
                                            <div className="w-full sm:w-44">
                                                <PickerMenu<string> value={mapping.role} options={roleOptions} onValueChange={(role) => changeMapping(mapping, role)} />
                                            </div>
                                            <AppButton size="xs" variant="quiet" onClick={() => removeMapping(mapping)}>
                                                {trans('Remove')}
                                            </AppButton>
                                        </li>
                                    ))}
                                </ul>
                            ) : null}
                            <form className="flex flex-wrap items-center gap-2" onSubmit={addMapping}>
                                <Input
                                    value={mappingForm.data.group}
                                    onChange={(event) => mappingForm.setData('group', event.target.value)}
                                    className="h-8 min-w-40 grow basis-48 font-ui-mono text-[12.5px]"
                                    placeholder={trans('Group name or ID')}
                                    aria-label={trans('Group name or ID')}
                                    autoComplete="off"
                                    spellCheck={false}
                                />
                                <div className="w-full sm:w-44">
                                    <PickerMenu<string>
                                        id="sso-mapping-role"
                                        value={mappingForm.data.role}
                                        options={roleOptions}
                                        onValueChange={(role) => mappingForm.setData('role', role)}
                                    />
                                </div>
                                <AppButton size="sm" type="submit" disabled={mappingForm.processing || !mappingForm.data.group.trim()}>
                                    {trans('Add')}
                                </AppButton>
                            </form>
                            <InputError message={mappingForm.errors.group ?? mappingForm.errors.role} />
                        </div>
                    </>
                ) : null}

                {connections.length ? (
                    <div className="ds-tile flex flex-col gap-2 px-5 py-3.5">
                        <div className="flex items-start justify-between gap-6">
                            <div className="flex min-w-0 flex-col gap-0.5">
                                <span className="text-[13.5px]/5 font-medium">{trans('Require SSO')}</span>
                                <span className={muted}>
                                    {trans(
                                        'Members get in only after signing in with SSO, and people on your domains can’t sign in with a password, Google or GitHub. The owner can always get in.',
                                    )}
                                </span>
                            </div>
                            <ToggleSwitch value={requireSso} label={trans('Require SSO')} disabled={!requireSso && !canRequire} onValueChange={saveRequire} />
                        </div>
                        {!requireSso && !canRequire ? (
                            <p className="text-[12.5px]/5 text-(--ds-text-faint)">{trans('Turn a connection on and run a test sign-in that works first.')}</p>
                        ) : !requireSso && !sso.isOwner && !sso.signedInWithSso ? (
                            <p className="text-[12.5px]/5 text-(--ds-text-faint)">{trans('To turn it on, sign in with SSO first, so you can still get in.')}</p>
                        ) : null}
                        <InputError message={requireError ?? undefined} />
                    </div>
                ) : null}
            </div>

            <SsoConnectionDialog
                open={dialogOpen}
                onOpenChange={setDialogOpen}
                sso={sso}
                connection={editingConnection}
                roleOptions={roleOptions}
                onCreated={(uid) => setEditing(uid)}
            />
        </section>
    );
}
