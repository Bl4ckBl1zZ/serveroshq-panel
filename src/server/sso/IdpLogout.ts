/** App\Sso\IdpLogout (app/Sso/IdpLogout.php): where to send someone signing out so their identity provider signs them out too. */
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { report } from '@/server/log';
import type { TrackedSsoSession } from './models/TrackedSsoSession';
import type { WorkspaceSsoConnection } from './models/WorkspaceSsoConnection';
import { OidcClient } from './OidcClient';
import { SamlLogout } from './SamlLogout';

export class IdpLogout {
    static phpClass = 'App\\Sso\\IdpLogout';

    constructor(
        private readonly saml: SamlLogout = SamlLogout.instance(),
        private readonly oidc: OidcClient = OidcClient.instance(),
    ) {}

    static instance(): IdpLogout {
        return app.make<IdpLogout>(IdpLogout.phpClass, () => new IdpLogout());
    }

    async urlFor(tracked: TrackedSsoSession): Promise<string | null> {
        const connection = await tracked.related<WorkspaceSsoConnection>('connection');
        if (!connection.isConfigured()) return null;
        try {
            if (connection.isSaml()) return (await this.saml.requestUrl(connection, tracked, Str.random(32)))?.url ?? null;
            return await this.oidc.endSessionUrl(connection, tracked.id_token, Str.random(32));
        } catch (e) {
            report(e);
            return null;
        }
    }
}
