/**
 * App\Support\Extensions\Prices and NoPrices (app/Support/Extensions/Prices.php,
 * NoPrices.php): plan and MCP pack prices, which a package provides. Bound under the
 * container key `prices` (AppServiceProvider binds NoPrices when nothing else does).
 */
import type { BillingInterval } from '@/server/enums/BillingInterval';
import type { Currency } from '@/server/enums/Currency';
import type { Plan } from '@/server/enums/Plan';
import { app } from '@/server/laravel/container';
import type { Workspace } from '@/server/models/Workspace';

export interface Prices {
    plan(plan: Plan, interval: BillingInterval, currency: Currency, workspace?: Workspace | null): number | null | Promise<number | null>;
    mcpPack(currency: Currency): number | null | Promise<number | null>;
}

export class NoPrices implements Prices {
    plan(): number | null {
        return null;
    }

    mcpPack(): number | null {
        return null;
    }
}

const noPrices = new NoPrices();

/** app(Prices::class). */
export function prices(): Prices {
    return app.bound('prices') ? app.make<Prices>('prices') : noPrices;
}
