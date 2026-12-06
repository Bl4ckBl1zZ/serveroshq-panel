/**
 * App\Sso\SamlMetadataRefresher (app/Sso/SamlMetadataRefresher.php): re-reads a SAML connection's
 * IdP metadata from its URL and takes the new sign-in URL, signing certificates and (when the
 * logout URL came from the metadata) logout URLs. A failure is kept on the connection and logged
 * once; a change of certificates is logged with their fingerprints.
 */
import { now } from '@/server/laravel/clock';
import { app } from '@/server/laravel/container';
import { Str } from '@/server/laravel/str';
import { Activity } from '@/server/models/Activity';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceSsoConnection } from './models/WorkspaceSsoConnection';
import { SamlClient, type SamlIdpMetadata } from './SamlClient';
import { blank } from './SamlToolkit';
import { SsoException } from './SsoException';
import { SsoTrust } from './SsoTrust';

export class SamlMetadataRefresher {
    static phpClass = 'App\\Sso\\SamlMetadataRefresher';

    constructor(private readonly saml: SamlClient = SamlClient.instance()) {}

    static instance(): SamlMetadataRefresher {
        return app.make<SamlMetadataRefresher>(SamlMetadataRefresher.phpClass, () => new SamlMetadataRefresher());
    }

    async refresh(connection: WorkspaceSsoConnection): Promise<'unchanged' | 'changed' | 'failed'> {
        const url = String(connection.idp_metadata_url ?? '');
        if (!connection.isSaml() || url === '') {
            return 'unchanged';
        }

        let parsed: SamlIdpMetadata;
        try {
            parsed = this.saml.parseMetadata(await this.saml.fetchMetadata(url));
            if (parsed.entityId !== connection.idp_entity_id) {
                throw new SsoException('The metadata now describes a different identity provider (' + parsed.entityId + '). Check the metadata URL.');
            }
        } catch (e) {
            if (!(e instanceof SsoException)) throw e;
            const first = connection.idp_metadata_error === null || connection.idp_metadata_error === undefined;
            await connection.forceFill({ idp_metadata_error: Str.limit(e.message + (e.detail !== null ? ' ' + e.detail : ''), 480) }).save();
            if (first) {
                await Activity.system(await connection.related<Workspace>('workspace'), 'sso.metadata_refresh_failed', connection.name, null, { error: e.message });
            }

            return 'failed';
        }

        const before = connection.idp_certificates ?? [];
        const proved = SsoTrust.proved(connection);
        const after = parsed.certificates;
        const fromMetadata = blank(connection.idp_slo_url) || connection.idp_slo_url === connection.idp_metadata_slo_url;
        const useSlo = fromMetadata && parsed.sloUrl !== null;
        await connection
            .forceFill({
                idp_certificates: after,
                idp_sso_url: parsed.ssoUrl,
                idp_slo_url: useSlo ? parsed.sloUrl : connection.idp_slo_url,
                idp_slo_response_url: useSlo ? parsed.sloResponseUrl : connection.idp_slo_response_url,
                idp_metadata_slo_url: parsed.sloUrl,
                idp_metadata_refreshed_at: now(),
                idp_metadata_error: null,
            })
            .save();
        // A certificate nobody here has seen is new trust wherever it came from.
        await SsoTrust.settle(connection, proved, true);

        // array_diff(): by value, every occurrence.
        const added = after.filter((cert) => !before.includes(cert));
        const removed = before.filter((cert) => !after.includes(cert));
        if (added.length === 0 && removed.length === 0) {
            return 'unchanged';
        }
        const fingerprint = (cert: string): string => WorkspaceSsoConnection.describeCertificate(cert).fingerprint;
        await Activity.system(await connection.related<Workspace>('workspace'), 'sso.metadata_certificates_changed', connection.name, null, {
            added: added.map(fingerprint),
            removed: removed.map(fingerprint),
        });

        return 'changed';
    }
}
