/**
 * App\Models\User (app/Models/User.php), table `users`.
 *
 * Besides the app's own methods this carries what Laravel's traits give a user and
 * the app relies on: MustVerifyEmail (hasVerifiedEmail, markEmailAsVerified),
 * Fortify's TwoFactorAuthenticatable (hasEnabledTwoFactorAuthentication,
 * recoveryCodes, replaceRecoveryCode: the columns hold PHP-serialised encrypt()
 * payloads, port/FACTS.md §1) and PasskeyAuthenticatable (user handle HMAC).
 * `avatar` is appended: the public URL of `avatar_path`.
 */
import crypto from 'node:crypto';
import type { Carbon } from '@/server/laravel/carbon';
import { config } from '@/server/laravel/config';
import { decrypt, encrypt } from '@/server/laravel/encrypter';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { Fortify } from '@/server/fortify/Fortify';
import { SessionCutoff } from '@/server/support/Auth/SessionCutoff';
import { RecoveryCode } from '@/server/fortify/RecoveryCode';
import { rawDb } from '@/server/orm/db';
import { Model } from '@/server/orm/Model';
import type { BelongsToMany, HasMany, MorphMany } from '@/server/orm/relations';
import { DatabaseNotification } from './DatabaseNotification';
import { Membership } from './Membership';
import { Passkey } from './Passkey';
import { SocialAccount } from './SocialAccount';
import { UserNote } from './UserNote';
import { Workspace } from './Workspace';
import { publicStorageUrl } from './seams';

export interface UserAttributes {
    id: number;
    name: string;
    email: string;
    email_verified_at: Carbon | null;
    password: string;
    remember_token: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    two_factor_secret: string | null;
    two_factor_recovery_codes: string | null;
    two_factor_confirmed_at: Carbon | null;
    avatar_path: string | null;
    mcp_terms_accepted_at: Carbon | null;
    is_admin: boolean;
    suspended_at: Carbon | null;
    suspended_reason: string | null;
    early_access_at: Carbon | null;
    locale: string | null;
    password_set_at: Carbon | null;
    signup_source: Record<string, string> | null;
    trial_used_at: Carbon | null;
    nav_layout: string | null;
    appearance: string | null;
    appearance_version: number;
    /** When they said yes to ServerOS's emails about updates and offers. */
    marketing_emails_at: Carbon | null;
    /** Whether IP addresses on their screen are blurred. */
    blur_ips: boolean;
    /** 'new' for the new dashboard, null for the classic one. */
    dashboard_design: 'new' | null;
    integrations_promo_seen_at: string | null;
    /** When the account was last signed out everywhere, in microseconds (SessionCutoff). */
    sessions_ended_at: number | null;
    /** Appended accessor: the public URL of avatar_path. */
    readonly avatar: string | null;
    /** column added by an extension package migration (not in this repo's schema) */
    changelog_seen_at?: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface User extends UserAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class User extends Model {
    /** The dashboard a new account starts on. */
    static readonly NEW_ACCOUNT_DASHBOARD = 'new' as const;

    static override table = 'users';
    static override phpClass = 'App\\Models\\User';
    static override fillable = ['name', 'email', 'password'];
    static override hidden = ['password', 'two_factor_secret', 'two_factor_recovery_codes', 'remember_token', 'avatar_path'];
    static override appends = ['avatar'];
    static override casts = {
        email_verified_at: 'datetime',
        password_set_at: 'datetime',
        password: 'hashed',
        two_factor_confirmed_at: 'datetime',
        early_access_at: 'datetime',
        mcp_terms_accepted_at: 'datetime',
        trial_used_at: 'datetime',
        changelog_seen_at: 'datetime',
        is_admin: 'boolean',
        suspended_at: 'datetime',
        signup_source: 'array',
        sessions_ended_at: 'integer',
        appearance_version: 'integer',
        marketing_emails_at: 'datetime',
        blur_ips: 'boolean',
    } as const;

    workspaces(): BelongsToMany<Workspace> {
        return this.belongsToMany(Workspace, 'user_workspace', 'user_id', 'workspace_id').using(Membership).withPivot('role', 'pinned_at').withTimestamps();
    }

    ownedWorkspaces(): HasMany<Workspace> {
        return this.hasMany(Workspace, 'owner_id', 'id');
    }

    socialAccounts(): HasMany<SocialAccount> {
        return this.hasMany(SocialAccount, 'user_id', 'id');
    }

    staffNotes(): HasMany<UserNote> {
        return this.hasMany(UserNote, 'user_id', 'id');
    }

    notifications(): MorphMany<DatabaseNotification> {
        return this.morphMany(DatabaseNotification, 'notifiable', 'notifiable_type', 'notifiable_id', 'id').latest();
    }

    passkeys(): HasMany<Passkey> {
        return this.hasMany(Passkey, 'user_id', 'id');
    }

    static override accessors = {
        avatar: (user: User): string | null => (user.avatar_path == null ? null : publicStorageUrl(user.avatar_path)),
    };

    /** The workspace joined first. */
    async defaultWorkspace(): Promise<Workspace | null> {
        return this.workspaces().orderBy('user_workspace.created_at').orderBy('user_workspace.id').first();
    }

    /** Ends every session and remember-me cookie of the user. */
    async signOutEverywhere(): Promise<void> {
        await rawDb()
            .deleteFrom(config<string>('session.table', 'sessions'))
            .where('user_id', '=', this.id)
            .execute();
        // Session rows only exist with the database driver: the cutoff turns the rest away (see SessionCutoff).
        this.forceFill({ remember_token: Str.random(60), sessions_ended_at: SessionCutoff.now() });
        await this.saveQuietly();
    }

    // ------------------------------------------------------------ MustVerifyEmail

    hasVerifiedEmail(): boolean {
        return this.email_verified_at != null;
    }

    async markEmailAsVerified(): Promise<boolean> {
        return this.forceFill({ email_verified_at: now() }).save();
    }

    getEmailForVerification(): string {
        return this.email;
    }

    getEmailForPasswordReset(): string {
        return this.email;
    }

    // ------------------------------------------------------------ TwoFactorAuthenticatable (Fortify, with `confirm` on)

    hasEnabledTwoFactorAuthentication(): boolean {
        if (Fortify.confirmsTwoFactorAuthentication()) return this.two_factor_secret != null && this.two_factor_confirmed_at != null;
        return this.two_factor_secret != null;
    }

    /** json_decode(decrypt(two_factor_recovery_codes)): the payload is PHP-serialised. */
    recoveryCodes(): string[] {
        const codes = this.two_factor_recovery_codes;
        if (codes == null) return [];
        return JSON.parse(String(decrypt(codes))) as string[];
    }

    /** Swaps a used recovery code for a new one (RecoveryCode::generate()), saves, then RecoveryCodeReplaced. */
    async replaceRecoveryCode(code: string): Promise<void> {
        const plain = String(decrypt(this.two_factor_recovery_codes));
        const fresh = RecoveryCode.generate();
        await this.forceFill({ two_factor_recovery_codes: encrypt(plain.split(code).join(fresh)) }).save();
        const { Event, RecoveryCodeReplaced } = await import('@/server/events');
        await Event.dispatch(new RecoveryCodeReplaced(this, code));
    }

    // ------------------------------------------------------------ PasskeyAuthenticatable

    async hasPasskeysEnabled(): Promise<boolean> {
        return this.passkeys().exists();
    }

    /** hash_hmac('sha256', 'users|'.$id, passkeys.user_handle_secret, binary). The secret defaults to the literal APP_KEY string. */
    getPasskeyUserHandle(): Buffer {
        const secret = config<string | null>('passkeys.user_handle_secret', null) ?? config<string | null>('fortify.passkeys.user_handle_secret', null) ?? String(config('app.key'));
        return crypto.createHmac('sha256', secret).update(`${this.getTable()}|${String(this.getKey())}`).digest();
    }

    getPasskeyDisplayName(): string {
        return this.name ?? this.email ?? String(this.getKey());
    }

    getPasskeyUsername(): string {
        return this.email ?? String(this.getKey());
    }
}
