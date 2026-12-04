/** App\Enums\BillingInterval. */
import { backedEnum, type EnumValue } from './enum';

export const BillingInterval = backedEnum('App\\Enums\\BillingInterval', {
    Monthly: 'monthly',
    Annual: 'annual',
});
export type BillingInterval = EnumValue<typeof BillingInterval>;
