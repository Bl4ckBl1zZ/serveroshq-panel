/**
 * App\Support\Entitlements\Entitlements: what a workspace may use. The contract and both
 * implementations live in `@/server/models/seams` (Workspace::hasFeature/limitOf read them);
 * `entitlements()` is app(Entitlements::class), bound under the `entitlements` key.
 */
export { entitlements, type Entitlements } from '@/server/models/seams';
