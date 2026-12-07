/**
 * App\Sso\Models\WorkspaceSsoConnection (app/Sso/Models/WorkspaceSsoConnection.php), table
 * `workspace_sso_connections`: a workspace's SAML or OpenID Connect connection to its
 * identity provider. Its public URLs are on the panel's own address (config('app.url')).
 */
import crypto from 'node:crypto';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { WorkspaceRole } from '@/server/enums/WorkspaceRole';
import { Carbon } from '@/server/laravel/carbon';
import { config } from '@/server/laravel/config';
import { Str } from '@/server/laravel/str';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { WorkspaceCustomRole } from '@/server/models/WorkspaceCustomRole';
import { WorkspaceEmailDomain } from '@/server/models/WorkspaceEmailDomain';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, BelongsToMany, HasMany } from '@/server/orm/relations';
import { Edition } from '@/server/support/Edition';
import { RoleChoice } from '@/server/support/Workspaces/RoleChoice';
import { SsoIdentity } from './SsoIdentity';
import { TrackedSsoSession } from './TrackedSsoSession';

export interface WorkspaceSsoConnectionAttributes {
    id: number;
    workspace_id: number;
    uid: string;
    type: string;
    name: string;
    enabled: boolean;
    issuer: string | null;
    client_id: string | null;
    client_secret: string | null;
    scopes: string;
    discovery: Record<string, unknown> | null;
    discovery_fetched_at: Carbon | null;
    jwks: Record<string, unknown> | null;
    jwks_fetched_at: Carbon | null;
    idp_entity_id: string | null;
    idp_sso_url: string | null;
    idp_certificates: string[] | null;
    idp_metadata_url: string | null;
    sign_requests: boolean;
    want_assertions_signed: boolean;
    sp_certificate: string | null;
    sp_private_key: string | null;
    sp_encryption_certificate: string | null;
    sp_encryption_private_key: string | null;
    sp_encryption_next_certificate: string | null;
    sp_encryption_next_private_key: string | null;
    require_encrypted_assertions: boolean;
    idp_slo_url: string | null;
    idp_slo_response_url: string | null;
    idp_metadata_slo_url: string | null;
    idp_metadata_refreshed_at: Carbon | null;
    idp_metadata_error: string | null;
    email_attribute: string | null;
    name_attribute: string | null;
    allow_idp_initiated: boolean;
    default_role: string;
    default_custom_role_id: number | null;
    group_attribute: string;
    sync_roles: boolean;
    shared_redirect_uri: boolean;
    ceiling: string[] | null;
    proved_trust: string[] | null;
    tested_at: Carbon | null;
    last_used_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

export interface CertificateDescription {
    subject: string | null;
    expiresAt: string | null;
    fingerprint: string;
}

const filled = (value: unknown): boolean => value !== null && value !== undefined && String(value).trim() !== '';

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface WorkspaceSsoConnection extends WorkspaceSsoConnectionAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class WorkspaceSsoConnection extends Model {
    static override table = 'workspace_sso_connections';
    static override phpClass = 'App\\Sso\\Models\\WorkspaceSsoConnection';
    static override fillable = ['type', 'name'];
    static override hidden = ['client_secret', 'sp_private_key', 'sp_encryption_private_key', 'sp_encryption_next_private_key'];
    static override casts = {
        enabled: 'boolean',
        client_secret: 'encrypted',
        discovery: 'array',
        discovery_fetched_at: 'datetime',
        jwks: 'array',
        jwks_fetched_at: 'datetime',
        idp_certificates: 'array',
        sign_requests: 'boolean',
        want_assertions_signed: 'boolean',
        sp_private_key: 'encrypted',
        sp_encryption_private_key: 'encrypted',
        sp_encryption_next_private_key: 'encrypted',
        require_encrypted_assertions: 'boolean',
        idp_metadata_refreshed_at: 'datetime',
        allow_idp_initiated: 'boolean',
        sync_roles: 'boolean',
        shared_redirect_uri: 'boolean',
        ceiling: 'array',
        proved_trust: 'array',
        tested_at: 'datetime',
        last_used_at: 'datetime',
    } as const;

    static readonly TYPES = ['oidc', 'saml'] as const;
    static readonly ENTRA_EMAIL = 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress';
    static readonly ENTRA_GROUPS = 'http://schemas.microsoft.com/ws/2008/06/identity/claims/groups';
    static readonly ENTRA_NAME = 'http://schemas.microsoft.com/identity/claims/displayname';

    protected static override booted(): void {
        this.creating((connection: WorkspaceSsoConnection) => {
            connection.uid = connection.uid || Str.lower(Str.random(24));
        });
    }

    override getRouteKeyName(): string {
        return 'uid';
    }

    static forWorkspace(workspace: Workspace): HasMany<WorkspaceSsoConnection> {
        return workspace.hasMany(WorkspaceSsoConnection, 'workspace_id', 'id').orderBy('id');
    }

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    domains(): BelongsToMany<WorkspaceEmailDomain> {
        return this.belongsToMany(WorkspaceEmailDomain, 'workspace_sso_connection_domains', 'connection_id', 'email_domain_id').withTimestamps().orderBy('domain');
    }

    async servesEmail(email: string): Promise<boolean> {
        const at = email.lastIndexOf('@');
        return at !== -1 && this.domains().whereNotNull('verified_at').where('domain', email.slice(at + 1).toLowerCase()).exists();
    }

    async servedDomains(): Promise<string[]> {
        return (await this.domains().whereNotNull('verified_at').pluck('domain')).map((d) => String(d));
    }

    isUsable(): boolean {
        return this.enabled && this.isConfigured();
    }

    sessions(): HasMany<TrackedSsoSession> {
        return this.hasMany(TrackedSsoSession, 'connection_id', 'id');
    }

    identities(): HasMany<SsoIdentity> {
        return this.hasMany(SsoIdentity, 'connection_id', 'id');
    }

    isOidc(): boolean {
        return this.type === 'oidc';
    }

    isSaml(): boolean {
        return this.type === 'saml';
    }

    isConfigured(): boolean {
        return this.isOidc() ? filled(this.issuer) && filled(this.client_id) : filled(this.idp_entity_id) && filled(this.idp_sso_url) && (this.idp_certificates ?? []).length > 0;
    }

    /**
     * The most this connection may give: what whoever turned it on had, less what anyone who changed it since
     * lacked. A connection from before this was kept gives up to what an Admin has.
     */
    ceilingPermissions(): WorkspacePermission[] {
        if (this.ceiling === null || this.ceiling === undefined) {
            return WorkspaceRole.permissions(WorkspaceRole.Admin);
        }

        return this.ceiling.map((p) => WorkspacePermission.tryFrom(p)).filter((p): p is WorkspacePermission => p !== null);
    }

    async covers(permissions: WorkspacePermission[]): Promise<boolean> {
        const ceiling = this.ceilingPermissions();
        const offered = WorkspacePermission.offered(await Edition.withoutBilling());

        return permissions.every((permission) => !offered.includes(permission) || ceiling.includes(permission));
    }

    /**
     * Whoever changes the connection answers for it from then on. Turning it on is a fresh start; any other change
     * can only lower what it gives.
     */
    async answeredForBy(actor: User, afresh = false): Promise<void> {
        let held = await (await this.related<Workspace>('workspace')).permissionsOf(actor);
        if (!afresh) {
            const ceiling = this.ceilingPermissions();
            held = held.filter((p) => ceiling.includes(p));
        }
        this.ceiling = held.map((p) => String(p));
    }

    async defaultRole(): Promise<RoleChoice> {
        const workspace = await this.related<Workspace>('workspace');
        if (this.default_custom_role_id !== null && workspace.hasCustomRoles()) {
            const custom = (await workspace.customRoles().find(this.default_custom_role_id)) as WorkspaceCustomRole | null;
            if (custom !== null) return RoleChoice.of(WorkspaceRole.Viewer, custom);
        }
        let role = WorkspaceRole.tryFrom(this.default_role);
        if (role === null || role === WorkspaceRole.Owner || (WorkspaceRole.isStaffRole(role) && !workspace.hasStaffRoles())) {
            role = workspace.hasStaffRoles() ? WorkspaceRole.Member : WorkspaceRole.Admin;
        }
        return RoleChoice.of(role, null);
    }

    /** The address every connection once shared. Only connections made before each had its own still use it. */
    static redirectUri(): string {
        return WorkspaceSsoConnection.rootUrl('/sso/callback');
    }

    /** A provider only sends codes to addresses registered for its client, so a code can't land on another connection's callback. */
    ownRedirectUri(): string {
        return WorkspaceSsoConnection.rootUrl(`/sso/callback/${this.uid}`);
    }

    currentRedirectUri(): string {
        return this.shared_redirect_uri ? WorkspaceSsoConnection.redirectUri() : this.ownRedirectUri();
    }

    static startUrl(workspace: Workspace): string {
        return WorkspaceSsoConnection.rootUrl(`/sso/${workspace.slug}`);
    }

    async connectionStartUrl(): Promise<string> {
        const workspace = await this.related<Workspace>('workspace');
        return `${WorkspaceSsoConnection.startUrl(workspace)}?${new URLSearchParams({ connection: this.uid }).toString()}`;
    }

    static backchannelLogoutUrl(): string {
        return WorkspaceSsoConnection.rootUrl('/sso/oidc/backchannel-logout');
    }

    static postLogoutRedirectUri(): string {
        return WorkspaceSsoConnection.rootUrl('/login');
    }

    slsUrl(): string {
        return WorkspaceSsoConnection.rootUrl(`/sso/saml/${this.uid}/sls`);
    }

    endSessionEndpoint(): string | null {
        const endpoint = this.discovery?.end_session_endpoint;
        return typeof endpoint === 'string' && endpoint !== '' ? endpoint : null;
    }

    hasIdpLogout(): boolean {
        return this.isSaml() ? filled(this.idp_slo_url) : this.endSessionEndpoint() !== null;
    }

    spEntityId(): string {
        return this.metadataUrl();
    }

    metadataUrl(): string {
        return WorkspaceSsoConnection.rootUrl(`/sso/saml/${this.uid}/metadata`);
    }

    acsUrl(): string {
        return WorkspaceSsoConnection.rootUrl(`/sso/saml/${this.uid}/acs`);
    }

    static rootUrl(path: string): string {
        return String(config('app.url') ?? '').replace(/\/+$/, '') + path;
    }

    async toPageProps(): Promise<Record<string, unknown>> {
        const start = await this.connectionStartUrl();
        const domains = (await this.related<WorkspaceEmailDomain[]>('domains')) ?? [];
        return {
            uid: this.uid,
            type: this.type,
            name: this.name,
            enabled: this.enabled,
            configured: this.isConfigured(),
            issuer: this.issuer,
            clientId: this.client_id,
            hasClientSecret: filled(this.client_secret),
            scopes: this.scopes,
            idpEntityId: this.idp_entity_id,
            idpSsoUrl: this.idp_sso_url,
            idpCertificates: (this.idp_certificates ?? []).map((cert) => WorkspaceSsoConnection.describeCertificate(cert)),
            idpMetadataUrl: this.idp_metadata_url,
            signRequests: this.sign_requests,
            wantAssertionsSigned: this.want_assertions_signed,
            emailAttribute: this.email_attribute,
            nameAttribute: this.name_attribute,
            allowIdpInitiated: this.allow_idp_initiated,
            defaultRole: RoleChoice.value(this.default_role, this.default_custom_role_id),
            groupAttribute: this.group_attribute,
            syncRoles: this.sync_roles,
            testedAt: this.tested_at?.toIso8601String() ?? null,
            lastUsedAt: this.last_used_at?.toIso8601String() ?? null,
            acsUrl: this.acsUrl(),
            spEntityId: this.spEntityId(),
            metadataUrl: this.metadataUrl(),
            slsUrl: this.slsUrl(),
            redirectUri: this.ownRedirectUri(),
            sharedRedirectUri: this.shared_redirect_uri,
            startUrl: start,
            testUrl: `${start}&test=1`,
            idpSloUrl: this.idp_slo_url,
            idpLogout: this.hasIdpLogout(),
            requireEncryptedAssertions: this.require_encrypted_assertions,
            encryptionCertificate: filled(this.sp_encryption_certificate) ? WorkspaceSsoConnection.describePem(String(this.sp_encryption_certificate)) : null,
            nextEncryptionCertificate: filled(this.sp_encryption_next_certificate) ? WorkspaceSsoConnection.describePem(String(this.sp_encryption_next_certificate)) : null,
            metadataRefreshedAt: this.idp_metadata_refreshed_at?.toIso8601String() ?? null,
            metadataError: this.idp_metadata_error,
            domains: domains.map((d) => d.id),
            domainNames: domains.filter((d) => d.verified_at !== null).map((d) => d.domain),
        };
    }

    static describePem(pem: string): CertificateDescription & { sha1: string; sha256: string } {
        const body = pem.replace(/-----(BEGIN|END) CERTIFICATE-----|\s+/g, '');
        const der = strictBase64(body) ?? Buffer.alloc(0);
        const pairs = (hex: string) => (hex.toUpperCase().match(/.{1,2}/g) ?? []).join(':');
        return {
            ...WorkspaceSsoConnection.describeCertificate(body),
            sha1: pairs(crypto.createHash('sha1').update(der).digest('hex')),
            sha256: pairs(crypto.createHash('sha256').update(der).digest('hex')),
        };
    }

    static describeCertificate(cert: string): CertificateDescription {
        const der = strictBase64(cert);
        let subject: string | null = null;
        let expiresAt: string | null = null;
        if (der !== null) {
            try {
                const x509 = new crypto.X509Certificate(der);
                const cn = x509.subject.split('\n').find((line) => line.startsWith('CN='));
                subject = cn !== undefined ? cn.slice(3) : null;
                expiresAt = Carbon.createFromTimestamp(Math.floor(Date.parse(x509.validTo) / 1000)).toIso8601String();
            } catch {
                subject = null;
                expiresAt = null;
            }
        }
        const fingerprint = der === null ? '' : (crypto.createHash('sha256').update(der).digest('hex').slice(0, 16).toUpperCase().match(/.{2}/g) ?? []).join(':');
        return { subject, expiresAt, fingerprint };
    }
}

/** base64_decode($value, true): null where PHP's strict decode fails. */
export function strictBase64(value: string): Buffer | null {
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
    return Buffer.from(value, 'base64');
}
