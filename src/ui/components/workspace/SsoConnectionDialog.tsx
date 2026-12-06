/** resources/js/components/workspace/SsoConnectionDialog.vue */
import { Check, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import type { FormEvent } from 'react';
import InputError from '@/ui/components/InputError';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/ui/components/ui/dialog';
import { Input } from '@/ui/components/ui/input';
import AppButton from '@/ui/components/workspace/AppButton';
import MorphHeight from '@/ui/components/workspace/MorphHeight';
import PickerMenu from '@/ui/components/workspace/PickerMenu';
import type { PickerOption } from '@/ui/components/workspace/PickerMenu';
import TickBox from '@/ui/components/workspace/TickBox';
import ToggleSwitch from '@/ui/components/workspace/ToggleSwitch';
import { appButtonClasses } from '@/ui/lib/appButton';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { SolarCopy as Copy, SolarDownload as Download } from '@/ui/lib/solarIcons';
import { toast } from '@/ui/lib/toast';
import { Transition } from '@/ui/lib/transition';
import { cn } from '@/ui/lib/utils';
import { workspacePath } from '@/ui/lib/workspaceRoute';
import { providerFromName } from './sso';
import type { Sso, SsoConnection, SsoProvider, SsoType } from './sso';
import SsoEncryptionPanel from './SsoEncryptionPanel';
import { ssoGuide } from './ssoGuides';
import SsoLinkedPeople from './SsoLinkedPeople';

type Props = {
    sso: Sso;
    connection: SsoConnection | null;
    roleOptions: PickerOption<string>[];
    /** v-model:open */
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onCreated?: (uid: string) => void;
};

type Form = {
    name: string;
    domains: number[];
    issuer: string;
    client_id: string;
    client_secret: string;
    scopes: string;
    idp_metadata_url: string;
    idp_metadata_xml: string;
    idp_entity_id: string;
    idp_sso_url: string;
    idp_slo_url: string;
    idp_certificates: string;
    email_attribute: string;
    name_attribute: string;
    group_attribute: string;
    sign_requests: boolean;
    want_assertions_signed: boolean;
    require_encrypted_assertions: boolean;
    allow_idp_initiated: boolean;
    default_role: string;
    sync_roles: boolean;
};

function fromConnection(c: SsoConnection | null): Form {
    return {
        name: c?.name ?? '',
        domains: c?.domains ?? [],
        issuer: c?.issuer ?? '',
        client_id: c?.clientId ?? '',
        client_secret: '',
        scopes: c?.scopes ?? 'openid email profile',
        idp_metadata_url: c?.idpMetadataUrl ?? '',
        idp_metadata_xml: '',
        idp_entity_id: c?.idpEntityId ?? '',
        idp_sso_url: c?.idpSsoUrl ?? '',
        idp_slo_url: c?.idpSloUrl ?? '',
        idp_certificates: c?.idpCertificatesPem ?? '',
        email_attribute: c?.emailAttribute ?? '',
        name_attribute: c?.nameAttribute ?? '',
        group_attribute: c?.groupAttribute ?? 'groups',
        sign_requests: c?.signRequests ?? false,
        want_assertions_signed: c?.wantAssertionsSigned ?? true,
        require_encrypted_assertions: c?.requireEncryptedAssertions ?? true,
        allow_idp_initiated: c?.allowIdpInitiated ?? false,
        default_role: c?.defaultRole ?? 'member',
        sync_roles: c?.syncRoles ?? false,
    };
}

function toggleDomain(list: number[], id: number, on: boolean): number[] {
    return on ? [...new Set([...list, id])] : list.filter((d) => d !== id);
}

const typeOptions: { value: SsoType; label: string }[] = [
    { value: 'saml', label: 'SAML' },
    { value: 'oidc', label: 'OpenID Connect' },
];

const labelClass = 'text-[12.5px]/4 text-(--ds-text-muted)';
const hintClass = 'text-[12.5px]/5 text-(--ds-text-faint)';
const sectionClass = 'text-[13px]/5 font-medium';
const textareaClass =
    'w-full rounded-md border border-input bg-transparent px-3 py-2 font-ui-mono text-xs/5 text-(--ds-text) outline-none placeholder:text-(--ds-text-faint) focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30';

export default function SsoConnectionDialog({ sso, connection, roleOptions, open, onOpenChange, onCreated }: Props) {
    const step: 'choose' | 'configure' = connection ? 'configure' : 'choose';

    const providers: { value: SsoProvider; label: string }[] = [
        { value: 'okta', label: 'Okta' },
        { value: 'entra', label: 'Microsoft Entra ID' },
        { value: 'google', label: 'Google Workspace' },
        { value: 'keycloak', label: 'Keycloak' },
        { value: 'other', label: trans('Something else') },
    ];

    const [provider, setProvider] = useState<SsoProvider>('okta');
    const [type, setType] = useState<SsoType>('saml');
    const [name, setName] = useState('Okta');
    const [newDomains, setNewDomains] = useState<number[]>([]);
    const [creating, setCreating] = useState(false);
    const [chooseError, setChooseError] = useState<string | null>(null);

    const [form, setForm] = useState<Form>(() => fromConnection(connection));
    const [errors, setErrors] = useState<Record<string, string>>({});
    const [saving, setSaving] = useState(false);
    const [pasteXml, setPasteXml] = useState(false);
    const [advanced, setAdvanced] = useState(false);
    const [copied, setCopied] = useState<string | null>(null);

    const update = (change: Partial<Form>) => setForm((current) => ({ ...current, ...change }));

    function freeDomains(): number[] {
        return sso.domains.filter((d) => d.connection === null).map((d) => d.id);
    }

    function domainOwner(id: number): string | null {
        const uid = sso.domains.find((d) => d.id === id)?.connection;
        if (!uid || uid === connection?.uid) return null;
        return sso.connections.find((c) => c.uid === uid)?.name ?? null;
    }

    function pickProvider(value: SsoProvider): void {
        setProvider(value);
        setType('saml');
        setName(value === 'other' ? '' : (providers.find((p) => p.value === value)?.label ?? ''));
    }

    useWatch(open, (value) => {
        if (!value) return;
        setForm(fromConnection(connection));
        setErrors({});
        setPasteXml(false);
        setAdvanced(false);
        if (connection) {
            setProvider(providerFromName(connection.name));
        } else {
            pickProvider('okta');
            setNewDomains(freeDomains());
        }
    });
    useWatch(connection?.uid, () => setForm(fromConnection(connection)));

    function create(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        setChooseError(null);
        setCreating(true);
        const before = new Set(sso.connections.map((c) => c.uid));
        router.post(
            workspacePath('/settings/sso'),
            { type, name, domains: newDomains },
            {
                preserveScroll: true,
                onSuccess: (page) => {
                    const next = (page.props as { sso?: Sso }).sso;
                    const made = next?.connections.find((c) => !before.has(c.uid));
                    if (made) onCreated?.(made.uid);
                },
                onError: (e) => {
                    setChooseError(e.type ?? e.name ?? e.domains ?? trans('That didn’t work.'));
                },
                onFinish: () => setCreating(false),
            },
        );
    }

    function save(event: FormEvent<HTMLFormElement>): void {
        event.preventDefault();
        const c = connection;
        if (!c) return;
        setErrors({});
        setSaving(true);
        const f = form;
        const common = {
            name: f.name,
            domains: f.domains,
            group_attribute: f.group_attribute,
            default_role: f.default_role,
            sync_roles: f.sync_roles,
        };
        const data =
            c.type === 'oidc'
                ? {
                      ...common,
                      issuer: f.issuer,
                      client_id: f.client_id,
                      client_secret: f.client_secret,
                      scopes: f.scopes,
                  }
                : {
                      ...common,
                      idp_metadata_url: f.idp_metadata_url,
                      refresh_metadata: !pasteXml && f.idp_metadata_url.trim() !== '',
                      ...(pasteXml && f.idp_metadata_xml.trim()
                          ? { idp_metadata_xml: f.idp_metadata_xml }
                          : {
                                idp_entity_id: f.idp_entity_id,
                                idp_sso_url: f.idp_sso_url,
                                idp_certificates: f.idp_certificates,
                            }),
                      idp_slo_url: f.idp_slo_url,
                      email_attribute: f.email_attribute,
                      name_attribute: f.name_attribute,
                      sign_requests: f.sign_requests,
                      want_assertions_signed: f.want_assertions_signed,
                      require_encrypted_assertions: f.require_encrypted_assertions,
                      allow_idp_initiated: f.allow_idp_initiated,
                  };
        router.put(workspacePath(`/settings/sso/${c.uid}`), data, {
            preserveScroll: true,
            onSuccess: (page) => {
                // Vue re-read the connection prop here, which already held the saved values.
                const saved = (page.props as { sso?: Sso }).sso?.connections.find((x) => x.uid === c.uid) ?? c;
                setForm(fromConnection(saved));
                setPasteXml(false);
            },
            onError: (e) => setErrors(e),
            onFinish: () => setSaving(false),
        });
    }

    function remove(): void {
        const c = connection;
        if (!c || !window.confirm(trans('Remove :name? People can’t sign in with it any more. Their accounts stay.', { name: c.name }))) return;
        router.delete(workspacePath(`/settings/sso/${c.uid}`), {
            preserveScroll: true,
            onSuccess: () => onOpenChange(false),
            onError: (e) => {
                if (e.connection) toast.error(e.connection);
            },
        });
    }

    const values: { label: string; value: string }[] = !connection
        ? []
        : connection.type === 'oidc'
          ? [
                { label: trans('Redirect URI'), value: connection.redirectUri },
                { label: trans('Post-logout redirect URI'), value: sso.postLogoutRedirectUri },
                { label: trans('Back-channel logout URL'), value: sso.backchannelLogoutUrl },
            ]
          : [
                { label: trans('ACS URL'), value: connection.acsUrl },
                { label: trans('Entity ID (audience)'), value: connection.spEntityId },
                { label: trans('Metadata URL'), value: connection.metadataUrl },
                { label: trans('SLS URL (single logout)'), value: connection.slsUrl },
            ];

    async function copy(text: string): Promise<void> {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(text);
            setTimeout(() => setCopied(null), 1500);
        } catch {
            toast.error(trans('Couldn’t copy; select it and copy by hand.'));
        }
    }

    const guide = ssoGuide(provider, connection?.type ?? type);

    const toggles: { key: 'want_assertions_signed' | 'sign_requests' | 'allow_idp_initiated'; label: string; hint: string }[] = [
        {
            key: 'want_assertions_signed',
            label: trans('Require signed assertions'),
            hint: trans('Off, the response as a whole must be signed instead.'),
        },
        {
            key: 'sign_requests',
            label: trans('Sign requests'),
            hint: trans('Our metadata then carries the certificate to check them with. Logout requests are signed whenever there’s an IdP logout URL.'),
        },
        {
            key: 'allow_idp_initiated',
            label: trans('Allow sign-in from the IdP’s app list'),
            hint: trans('Off, sign-ins have to start from ServerOS, which is safer.'),
        },
    ];

    function domainRows(selected: number[], onToggle: (id: number, on: boolean) => void) {
        return sso.domains.map((domain) => {
            const owner = domainOwner(domain.id);
            return (
                <label key={domain.id} className={cn('flex items-center gap-2.5 text-[13px]/5', owner && 'text-(--ds-text-faint)')}>
                    <TickBox value={selected.includes(domain.id)} disabled={!!owner} onValueChange={(on) => onToggle(domain.id, on)} />
                    <span className="font-ui-mono text-[12.5px]">{domain.domain}</span>
                    {owner ? <span className="text-[12px]">{trans('uses :name', { name: owner ?? '' })}</span> : null}
                </label>
            );
        });
    }

    const chooseStep = (
        <form key="choose" className="flex max-h-[68svh] flex-col gap-5 overflow-y-auto" onSubmit={create}>
            <div className="flex flex-col gap-2">
                <span className={labelClass}>{trans('Identity provider')}</span>
                <div className="ds-tile ds-tile-rows flex flex-col">
                    {providers.map((option) => (
                        <button
                            key={option.value}
                            type="button"
                            className="ds-tile-row flex cursor-pointer items-center justify-between gap-3 px-4 py-2.5 text-left text-[13.5px]/5 hover:bg-(--ds-hover)"
                            aria-pressed={provider === option.value}
                            onClick={() => pickProvider(option.value)}
                        >
                            <span>{option.label}</span>
                            {provider === option.value ? <Check className="size-4 text-(--ds-text)" strokeWidth={1.75} /> : null}
                        </button>
                    ))}
                </div>
            </div>

            <div className="flex flex-col gap-2">
                <span className={labelClass}>{trans('Protocol')}</span>
                <div className="ds-segments self-start" role="group">
                    {typeOptions.map((option) => (
                        <button key={option.value} type="button" className="cursor-pointer" aria-pressed={type === option.value} onClick={() => setType(option.value)}>
                            {option.label}
                        </button>
                    ))}
                </div>
                <p className={hintClass}>
                    {type === 'saml'
                        ? trans('SAML works with almost every identity provider, can send groups, and encrypts each sign-in to ServerOS.')
                        : trans('OpenID Connect is quicker to set up where your provider has it.')}
                </p>
            </div>

            <div className="flex flex-col gap-1.5">
                <label htmlFor="sso-name" className={labelClass}>
                    {trans('Name')}
                </label>
                <Input id="sso-name" value={name} onChange={(event) => setName(event.target.value)} className="h-8 text-[13px]" placeholder={trans('Acme SSO')} maxLength={80} />
                <p className={hintClass}>{trans('People see it on the sign-in page and in the activity log.')}</p>
            </div>

            {sso.domains.length ? (
                <div className="flex flex-col gap-2">
                    <span className={labelClass}>{trans('Domains it signs in')}</span>
                    {domainRows(newDomains, (id, on) => setNewDomains((list) => toggleDomain(list, id, on)))}
                </div>
            ) : null}

            <InputError message={chooseError ?? undefined} />

            <div className="flex justify-end gap-2">
                <AppButton variant="quiet" onClick={() => onOpenChange(false)}>
                    {trans('Cancel')}
                </AppButton>
                <AppButton variant="primary" type="submit" disabled={creating}>
                    {trans('Continue')}
                    <ChevronRight className="size-3.5" strokeWidth={1.75} />
                </AppButton>
            </div>
        </form>
    );

    const configureStep = connection ? (
        <form key="configure" className="flex max-h-[68svh] flex-col gap-5 overflow-y-auto" onSubmit={save}>
            <ol className="flex list-decimal flex-col gap-1 pl-5 text-[13px]/5 text-(--ds-text-secondary)">
                {guide.map((line) => (
                    <li key={line}>{line}</li>
                ))}
            </ol>

            <div className="flex flex-col gap-2">
                <span className={labelClass}>{trans('Paste these into your identity provider')}</span>
                <div className="rounded-lg border border-(--ds-border) bg-(--ds-field)">
                    {values.map((item, i) => {
                        const CopyIcon = copied === item.value ? Check : Copy;
                        return (
                            <div key={item.label} className={cn('flex flex-col gap-0.5 px-3.5 py-2.5', i > 0 && 'border-t border-(--ds-divider)')}>
                                <span className="text-[12px]/4 text-(--ds-text-muted)">{item.label}</span>
                                <button
                                    type="button"
                                    className="flex cursor-pointer items-center gap-1.5 text-left font-ui-mono text-[12px]/5 break-all hover:text-(--ds-text)"
                                    title={trans('Copy')}
                                    onClick={() => void copy(item.value)}
                                >
                                    {item.value}
                                    <CopyIcon className="size-3 shrink-0 text-(--ds-text-faint)" strokeWidth={1.75} />
                                </button>
                            </div>
                        );
                    })}
                </div>
                {connection.sharedRedirectUri && (
                    <p className="text-[12.5px]/5 text-(--ds-amber)">
                        {trans('This connection still uses the old redirect URI. Add the one above at your identity provider, then run a test sign-in to switch to it.')}
                    </p>
                )}
            </div>

            <div className="flex flex-col gap-1.5">
                <label htmlFor="sso-edit-name" className={labelClass}>
                    {trans('Name')}
                </label>
                <Input id="sso-edit-name" value={form.name} onChange={(event) => update({ name: event.target.value })} className="h-8 text-[13px]" maxLength={80} />
                <InputError message={errors.name} />
            </div>

            <div className="flex flex-col gap-2">
                <span className={labelClass}>{trans('Domains it signs in')}</span>
                {!sso.domains.length ? (
                    <p className={hintClass}>{trans('Verify a domain first. Only emails on the domains you tick here can sign in through this connection.')}</p>
                ) : null}
                {domainRows(form.domains, (id, on) => setForm((current) => ({ ...current, domains: toggleDomain(current.domains, id, on) })))}
                <InputError message={errors.domains} />
            </div>

            {connection.type === 'oidc' ? (
                <>
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="sso-issuer" className={labelClass}>
                            {trans('Issuer URL')}
                        </label>
                        <Input
                            id="sso-issuer"
                            value={form.issuer}
                            onChange={(event) => update({ issuer: event.target.value })}
                            className="h-8 font-ui-mono text-[12.5px]"
                            placeholder="https://acme.okta.com"
                            spellCheck={false}
                            autoComplete="off"
                        />
                        <InputError message={errors.issuer} />
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="sso-client-id" className={labelClass}>
                                {trans('Client ID')}
                            </label>
                            <Input
                                id="sso-client-id"
                                value={form.client_id}
                                onChange={(event) => update({ client_id: event.target.value })}
                                className="h-8 font-ui-mono text-[12.5px]"
                                spellCheck={false}
                                autoComplete="off"
                            />
                            <InputError message={errors.client_id} />
                        </div>
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="sso-client-secret" className={labelClass}>
                                {trans('Client secret')}
                            </label>
                            <Input
                                id="sso-client-secret"
                                value={form.client_secret}
                                onChange={(event) => update({ client_secret: event.target.value })}
                                type="password"
                                className="h-8 font-ui-mono text-[12.5px]"
                                placeholder={connection.hasClientSecret ? trans('Saved. Leave blank to keep.') : ''}
                                autoComplete="new-password"
                            />
                            <InputError message={errors.client_secret} />
                        </div>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="sso-scopes" className={labelClass}>
                                {trans('Scopes')}
                            </label>
                            <Input
                                id="sso-scopes"
                                value={form.scopes}
                                onChange={(event) => update({ scopes: event.target.value })}
                                className="h-8 font-ui-mono text-[12.5px]"
                                spellCheck={false}
                            />
                            <InputError message={errors.scopes} />
                        </div>
                        <div className="flex flex-col gap-1.5">
                            <label htmlFor="sso-groups" className={labelClass}>
                                {trans('Groups claim')}
                            </label>
                            <Input
                                id="sso-groups"
                                value={form.group_attribute}
                                onChange={(event) => update({ group_attribute: event.target.value })}
                                className="h-8 font-ui-mono text-[12.5px]"
                                placeholder="groups"
                                spellCheck={false}
                            />
                            <InputError message={errors.group_attribute} />
                        </div>
                    </div>
                    <p className={hintClass}>
                        {connection.idpLogout
                            ? trans('Logging out of ServerOS logs out at your provider too.')
                            : trans('Your provider doesn’t list a logout endpoint, so logging out of ServerOS only logs out of ServerOS.')}
                    </p>
                </>
            ) : (
                <>
                    <div className="flex flex-col gap-1.5">
                        <div className="flex items-center justify-between">
                            <label htmlFor={pasteXml ? 'sso-metadata-xml' : 'sso-metadata-url'} className={labelClass}>
                                {pasteXml ? trans('IdP metadata XML') : trans('IdP metadata URL')}
                            </label>
                            <button
                                type="button"
                                className="cursor-pointer text-[12.5px]/4 text-(--ds-text-muted) underline-offset-4 hover:underline"
                                onClick={() => setPasteXml(!pasteXml)}
                            >
                                {pasteXml ? trans('Use a URL instead') : trans('Paste XML instead')}
                            </button>
                        </div>
                        {pasteXml ? (
                            <textarea
                                id="sso-metadata-xml"
                                value={form.idp_metadata_xml}
                                onChange={(event) => update({ idp_metadata_xml: event.target.value })}
                                rows={5}
                                spellCheck={false}
                                placeholder="<md:EntityDescriptor …>"
                                className={textareaClass}
                            />
                        ) : (
                            <Input
                                id="sso-metadata-url"
                                value={form.idp_metadata_url}
                                onChange={(event) => update({ idp_metadata_url: event.target.value })}
                                className="h-8 font-ui-mono text-[12.5px]"
                                placeholder="https://acme.okta.com/app/…/sso/saml/metadata"
                                spellCheck={false}
                                autoComplete="off"
                            />
                        )}
                        <p className={hintClass}>
                            {pasteXml
                                ? trans('Saving reads the entity ID, sign-in and logout URLs and certificates from it.')
                                : trans('Saving reads the entity ID, sign-in and logout URLs and certificates from it, and ServerOS reads it again each day for new certificates.')}
                        </p>
                        {connection.metadataError ? (
                            <p className="text-[12.5px]/5 text-(--ds-amber)">
                                {trans('The last daily read didn’t work, so the saved copy is in use: :error', { error: connection.metadataError })}
                            </p>
                        ) : null}
                        <InputError message={errors.idp_metadata_xml ?? errors.idp_metadata_url} />
                    </div>

                    {!pasteXml ? (
                        <>
                            <div className="grid gap-3 sm:grid-cols-2">
                                <div className="flex flex-col gap-1.5">
                                    <label htmlFor="sso-entity" className={labelClass}>
                                        {trans('IdP entity ID')}
                                    </label>
                                    <Input
                                        id="sso-entity"
                                        value={form.idp_entity_id}
                                        onChange={(event) => update({ idp_entity_id: event.target.value })}
                                        className="h-8 font-ui-mono text-[12.5px]"
                                        spellCheck={false}
                                    />
                                    <InputError message={errors.idp_entity_id} />
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    <label htmlFor="sso-sso-url" className={labelClass}>
                                        {trans('IdP sign-in URL')}
                                    </label>
                                    <Input
                                        id="sso-sso-url"
                                        value={form.idp_sso_url}
                                        onChange={(event) => update({ idp_sso_url: event.target.value })}
                                        className="h-8 font-ui-mono text-[12.5px]"
                                        spellCheck={false}
                                    />
                                    <InputError message={errors.idp_sso_url} />
                                </div>
                            </div>
                            <div className="flex flex-col gap-1.5">
                                <label htmlFor="sso-certs" className={labelClass}>
                                    {trans('Signing certificates')}
                                </label>
                                <textarea
                                    id="sso-certs"
                                    value={form.idp_certificates}
                                    onChange={(event) => update({ idp_certificates: event.target.value })}
                                    rows={4}
                                    spellCheck={false}
                                    placeholder="-----BEGIN CERTIFICATE-----"
                                    className={textareaClass}
                                />
                                <p className={hintClass}>{trans('Paste two while your IdP rotates its certificate. Either one is accepted.')}</p>
                                {connection.idpCertificates.length ? (
                                    <ul className="flex flex-col gap-0.5">
                                        {connection.idpCertificates.map((cert) => (
                                            <li key={cert.fingerprint} className="font-ui-mono text-[11.5px]/4 text-(--ds-text-muted)">
                                                {cert.subject ?? trans('Certificate')} · {cert.fingerprint}
                                                {cert.expiresAt ? <> · {trans('until :date', { date: new Date(cert.expiresAt).toLocaleDateString() })}</> : null}
                                            </li>
                                        ))}
                                    </ul>
                                ) : null}
                                <InputError message={errors.idp_certificates} />
                            </div>
                        </>
                    ) : null}

                    <div className="flex flex-col gap-2">
                        <span className={sectionClass}>{trans('Encryption')}</span>
                        <SsoEncryptionPanel
                            required={form.require_encrypted_assertions}
                            onRequiredChange={(value) => update({ require_encrypted_assertions: value })}
                            connection={connection}
                        />
                    </div>

                    <div className="flex flex-col gap-1.5">
                        <span className={sectionClass}>{trans('Logout')}</span>
                        <label htmlFor="sso-slo-url" className={labelClass}>
                            {trans('IdP logout URL')}
                        </label>
                        <Input
                            id="sso-slo-url"
                            value={form.idp_slo_url}
                            onChange={(event) => update({ idp_slo_url: event.target.value })}
                            className="h-8 font-ui-mono text-[12.5px]"
                            placeholder={trans('From the metadata, or paste it')}
                            spellCheck={false}
                            autoComplete="off"
                        />
                        <p className={hintClass}>
                            {trans(
                                'With one, logging out of ServerOS logs out at your IdP too, with a signed request. Logouts your IdP sends to the SLS URL end people’s ServerOS sessions.',
                            )}
                        </p>
                        {connection.idpSloUrl ? (
                            <a
                                href={workspacePath(`/settings/sso/${connection.uid}/certificate?use=signing`)}
                                className={appButtonClasses('quiet', 'xs', 'self-start')}
                                download
                            >
                                <Download className="size-3.5" strokeWidth={1.75} />
                                {trans('Signing certificate (PEM)')}
                            </a>
                        ) : null}
                        <InputError message={errors.idp_slo_url} />
                    </div>

                    <button
                        type="button"
                        className="flex cursor-pointer items-center gap-1 self-start text-[12.5px]/4 text-(--ds-text-muted) hover:text-(--ds-text)"
                        aria-expanded={advanced}
                        onClick={() => setAdvanced(!advanced)}
                    >
                        <ChevronRight className={cn('size-3.5 transition-transform', advanced && 'rotate-90')} strokeWidth={1.75} />
                        {trans('Attributes and signing')}
                    </button>
                    {advanced ? (
                        <div className="flex flex-col gap-4">
                            <div className="grid gap-3 sm:grid-cols-3">
                                <div className="flex flex-col gap-1.5">
                                    <label htmlFor="sso-email-attr" className={labelClass}>
                                        {trans('Email attribute')}
                                    </label>
                                    <Input
                                        id="sso-email-attr"
                                        value={form.email_attribute}
                                        onChange={(event) => update({ email_attribute: event.target.value })}
                                        className="h-8 font-ui-mono text-[12.5px]"
                                        placeholder={trans('email or NameID')}
                                        spellCheck={false}
                                    />
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    <label htmlFor="sso-name-attr" className={labelClass}>
                                        {trans('Name attribute')}
                                    </label>
                                    <Input
                                        id="sso-name-attr"
                                        value={form.name_attribute}
                                        onChange={(event) => update({ name_attribute: event.target.value })}
                                        className="h-8 font-ui-mono text-[12.5px]"
                                        placeholder="displayName"
                                        spellCheck={false}
                                    />
                                </div>
                                <div className="flex flex-col gap-1.5">
                                    <label htmlFor="sso-groups-attr" className={labelClass}>
                                        {trans('Groups attribute')}
                                    </label>
                                    <Input
                                        id="sso-groups-attr"
                                        value={form.group_attribute}
                                        onChange={(event) => update({ group_attribute: event.target.value })}
                                        className="h-8 font-ui-mono text-[12.5px]"
                                        placeholder="groups"
                                        spellCheck={false}
                                    />
                                </div>
                            </div>
                            <p className={cn('-mt-2', hintClass)}>{trans('Left empty, ServerOS looks for the usual names, Entra’s included.')}</p>
                            {toggles.map((toggle) => (
                                <div key={toggle.key} className="flex items-start justify-between gap-6">
                                    <div className="flex min-w-0 flex-col gap-0.5">
                                        <span className="text-[13px]/5 font-medium">{toggle.label}</span>
                                        <span className="text-[12.5px]/5 text-(--ds-text-muted)">{toggle.hint}</span>
                                    </div>
                                    <ToggleSwitch value={form[toggle.key]} label={toggle.label} onValueChange={(value) => update({ [toggle.key]: value })} />
                                </div>
                            ))}
                        </div>
                    ) : null}
                </>
            )}

            <div className="flex flex-col gap-3">
                <span className={sectionClass}>{trans('Roles')}</span>
                <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
                    <div className="flex min-w-0 flex-col gap-0.5">
                        <span className="text-[13px]/5">{trans('Default role')}</span>
                        <span className={hintClass}>{trans('For people joining through it whose groups don’t map to a role.')}</span>
                    </div>
                    <div className="w-full sm:w-44">
                        <PickerMenu<string> id="sso-default-role" value={form.default_role} options={roleOptions} onValueChange={(value) => update({ default_role: value })} />
                    </div>
                    <InputError className="w-full" message={errors.default_role} />
                </div>
                <div className="flex items-start justify-between gap-6">
                    <div className="flex min-w-0 flex-col gap-0.5">
                        <span className="text-[13px]/5">{trans('Keep roles in sync with groups')}</span>
                        <span className={hintClass}>
                            {trans(
                                'Each sign-in through it sets the member’s role from their groups, or the default role. Off, roles are only set when people first join. The owner never changes.',
                            )}
                        </span>
                    </div>
                    <ToggleSwitch value={form.sync_roles} label={trans('Keep roles in sync with groups')} onValueChange={(value) => update({ sync_roles: value })} />
                </div>
            </div>

            {connection.members ? (
                <div className="flex flex-col gap-2">
                    <span className={sectionClass}>{trans('People')}</span>
                    <SsoLinkedPeople connection={connection} />
                </div>
            ) : null}

            <div className="flex items-center justify-between gap-2 border-t border-(--ds-divider) pt-4">
                <AppButton variant="quiet" onClick={remove}>
                    {trans('Remove')}
                </AppButton>
                <div className="flex gap-2">
                    <AppButton variant="quiet" onClick={() => onOpenChange(false)}>
                        {trans('Close')}
                    </AppButton>
                    <AppButton variant="primary" type="submit" disabled={saving}>
                        {trans('Save')}
                    </AppButton>
                </div>
            </div>
        </form>
    ) : null;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="workspace-panel ds-modal font-ui text-foreground sm:max-w-xl">
                <DialogHeader>
                    <DialogTitle>{step === 'choose' ? trans('Add an SSO connection') : connection?.name}</DialogTitle>
                    <DialogDescription>
                        {step === 'choose'
                            ? trans('Pick your identity provider. You can change the details later.')
                            : connection?.type === 'saml'
                              ? trans('SAML connection')
                              : trans('OpenID Connect connection')}
                    </DialogDescription>
                </DialogHeader>

                <MorphHeight>
                    <Transition name="morph" mode="out-in">
                        {step === 'choose' ? chooseStep : configureStep}
                    </Transition>
                </MorphHeight>
            </DialogContent>
        </Dialog>
    );
}
