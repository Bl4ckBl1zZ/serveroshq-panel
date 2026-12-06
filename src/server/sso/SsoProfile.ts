/** App\Sso\SsoProfile (app/Sso/SsoProfile.php): who the identity provider says signed in. */
import { validateEmailValue } from '@/server/laravel/validation/email';

export class SsoProfile {
    static phpClass = 'App\\Sso\\SsoProfile';

    constructor(
        readonly subject: string,
        readonly email: string,
        readonly name: string | null,
        readonly groups: string[],
    ) {}

    domain(): string {
        const at = this.email.lastIndexOf('@');
        return at === -1 ? '' : this.email.slice(at + 1).toLowerCase();
    }

    static groupsFrom(value: unknown): string[] {
        const values: unknown[] = Array.isArray(value) ? value : typeof value === 'string' ? [value] : value !== null && typeof value === 'object' ? Object.values(value) : [];
        const out: string[] = [];
        for (const item of values) {
            if (typeof item !== 'string' && !(typeof item === 'number' && Number.isInteger(item))) continue;
            const trimmed = String(item).trim();
            if (trimmed !== '' && !out.includes(trimmed)) out.push(trimmed);
        }
        return out;
    }

    static normalizeEmail(value: unknown): string | null {
        if (Array.isArray(value)) value = value[0] ?? null;
        if (typeof value !== 'string') return null;
        const email = value.trim().toLowerCase();
        return validateEmailValue(email, ['filter']) ? email : null;
    }
}
