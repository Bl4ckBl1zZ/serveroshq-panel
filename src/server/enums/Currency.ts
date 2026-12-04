/**
 * App\Enums\Currency.
 */
import type { Request } from '@/server/http/Request';
import { COUNTRY } from '@/server/http/middleware/app/TrustCloudflare';
import type { Workspace } from '@/server/models/Workspace';
import { backedEnum, type EnumValue } from './enum';

const EURO_COUNTRIES = ['AT', 'BE', 'HR', 'CY', 'EE', 'FI', 'FR', 'DE', 'GR', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PT', 'SK', 'SI', 'ES', 'AD', 'MC', 'SM', 'VA', 'ME', 'XK'];

const DOLLAR_COUNTRIES = ['US', 'PR', 'GU', 'VI', 'AS', 'MP', 'UM', 'EC', 'SV', 'PA', 'TL', 'FM', 'MH', 'PW'];

const cases = { GBP: 'GBP', USD: 'USD', EUR: 'EUR' } as const;
type C = (typeof cases)[keyof typeof cases];

export const Currency = backedEnum('App\\Enums\\Currency', cases, {
    symbol(currency: C): string {
        return { GBP: '£', USD: '$', EUR: '€' }[currency];
    },

    forCountry(country: string | null | undefined): C {
        const c = String(country ?? '').toUpperCase();
        if (DOLLAR_COUNTRIES.includes(c)) return cases.USD;
        if (EURO_COUNTRIES.includes(c)) return cases.EUR;
        return cases.GBP;
    },

    /** Currency::forVisitor(): ?currency=, else the visitor's Cloudflare country. */
    forVisitor(request: Request): C {
        const picked = Currency.tryFrom(String(request.queryParam<unknown>('currency') ?? '').toUpperCase());
        return picked ?? Currency.forCountry((request.attributes.get(COUNTRY) as string | undefined) ?? null);
    },

    /** Currency::forWorkspace(): the Billing extension's currency for the workspace, else the visitor's. */
    async forWorkspace(workspace: Workspace, request: Request): Promise<C> {
        const { billing } = await import('@/server/models/seams');
        return (await billing().currency(workspace)) ?? Currency.forVisitor(request);
    },
});
export type Currency = EnumValue<typeof Currency>;
