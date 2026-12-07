/** App\Sso\SsoLinkRequired (app/Sso/SsoLinkRequired.php): the account exists but has to prove itself once before SSO signs it in. */
import type { User } from '@/server/models/User';

export class SsoLinkRequired extends Error {
    static phpClass = 'App\\Sso\\SsoLinkRequired';

    constructor(readonly user: User) {
        super('Sign in to your ServerOS account once to link it.');
        this.name = 'SsoLinkRequired';
    }
}
