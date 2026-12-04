/**
 * App\Support\Brand (app/Support/Brand.php): who runs this panel, from config('serveros.brand.*'):
 * the company, its address and website, legal links, and the email agents commit as.
 *
 *   Brand.signOff();      // the company, or the app name
 *   Brand.agentEmail();   // 'agent@serveros.test' unless set
 */
import { config } from '@/server/laravel/config';
import { parseUrlHost } from '@/server/laravel/php';
import { validateEmailValue } from '@/server/laravel/validation/email';

function filled(key: string): string | null {
    const value = config(`serveros.brand.${key}`);
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

export const Brand = {
    company(): string | null {
        return filled('company');
    },

    signOff(): string {
        return Brand.company() ?? String(config('app.name') ?? '');
    },

    address(): string | null {
        return filled('address');
    },

    website(): string {
        const url = String(config('app.url') ?? '');
        return filled('website') ?? (parseUrlHost(url) || url);
    },

    agentEmail(): string {
        const email = filled('agent_email') ?? `agent@${String(config('app.domain') ?? '')}`;
        return validateEmailValue(email, ['filter']) && /^[A-Za-z0-9._%+@-]+$/.test(email) ? email : 'agent@localhost';
    },

    shared(): { company: string | null; terms: string | null; privacy: string | null; source: string | null } {
        return { company: Brand.company(), terms: filled('terms_url'), privacy: filled('privacy_url'), source: filled('source_url') };
    },
};
