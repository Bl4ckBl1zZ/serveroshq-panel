/**
 * App\Support\Extensions\Billing and NoBilling. The contract lives in `@/server/models/seams`
 * (Workspace::billingSummary reads it); bind a package's under `billing`.
 */
export { billing, noBilling as NoBilling, type Billing, type BillingContract, type BillingSummary } from '@/server/models/seams';
