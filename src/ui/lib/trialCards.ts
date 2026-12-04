/** resources/js/lib/trialCards.ts */
import { packageModules } from '@/ui/extensions';
export type TrialCardsCopy = {
    checking: string;
    pending: string;
};

const fromPackages = packageModules<{ default: TrialCardsCopy }>('trialCards');

export const trialCardsCopy: TrialCardsCopy = Object.values(fromPackages)[0]
    ?.default ?? {
    checking: 'Checking your card…',
    pending: 'Your card is still being confirmed. Refresh in a moment.',
};
