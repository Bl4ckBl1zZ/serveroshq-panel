/**
 * App\Support\Extensions\TrialCards and NoTrialCards. The contract lives in
 * `@/server/models/seams` (the models read it); bind a package's under `trialCards`
 * (`app.instance('trialCards', cards)`, app(TrialCards::class) in PHP).
 */
export { noTrialCards as NoTrialCards, trialCards, type TrialCards } from '@/server/models/seams';
