/**
 * App\Models\SocialAccount (app/Models/SocialAccount.php), table `social_accounts`.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import { config } from '@/server/laravel/config';
import type { BelongsTo } from '@/server/orm/relations';
import { User } from './User';

/** Laravel's filled(). */
const filled = (value: unknown): boolean =>
    value !== null && value !== undefined && !(typeof value === 'string' && value.trim() === '') && !(Array.isArray(value) && value.length === 0);

/** PHP (bool). */
const phpBool = (value: unknown): boolean =>
    !(value === null || value === undefined || value === false || value === 0 || value === '' || value === '0' || (Array.isArray(value) && value.length === 0));

export interface SocialAccountAttributes {
    id: number;
    user_id: number;
    provider: string;
    provider_id: string;
    email: string | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface SocialAccount extends SocialAccountAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class SocialAccount extends Model {
    static override table = 'social_accounts';
    static override phpClass = 'App\\Models\\SocialAccount';
    static override fillable = ['provider', 'provider_id', 'email'];

    static readonly PROVIDERS = ['google', 'github'] as const;

    user(): BelongsTo<User> {
        return this.belongsTo(User, 'user_id', 'id');
    }

    static enabled(): string[] {
        return SocialAccount.PROVIDERS.filter((provider) => filled(config(`services.${provider}.client_id`)) && filled(config(`services.${provider}.client_secret`)));
    }

    static googleIdentityButton(): boolean {
        return phpBool(config('services.google.identity_button')) && SocialAccount.enabled().includes('google');
    }

    static googleIdentityClientId(host: string): string | null {
        return SocialAccount.googleIdentityButton() && host === config('app.domain') ? String(config('services.google.client_id') ?? '') : null;
    }
}
