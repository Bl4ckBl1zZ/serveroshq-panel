/**
 * App\Sso\Console\RefreshSsoMetadata (app/Sso/Console/RefreshSsoMetadata.php):
 * `sso:refresh-metadata`, daily at 04:23 (IdentityServiceProvider). Reads each SAML
 * connection's IdP metadata from its URL again, picking up new signing certificates.
 */
import { Command, type CommandContext, type CommandModule } from '@/server/console/Command';
import { report } from '@/server/log';
import { WorkspaceSsoConnection } from '../models/WorkspaceSsoConnection';

export const signature = 'sso:refresh-metadata';

export const description = 'Read each SAML connection’s IdP metadata from its URL again, picking up new signing certificates';

export async function handle(cmd: CommandContext): Promise<number> {
    // Loaded when the command runs: the provider registers it on every boot.
    const { SamlMetadataRefresher } = await import('../SamlMetadataRefresher');
    const refresher = SamlMetadataRefresher.instance();
    const counts = { unchanged: 0, changed: 0, failed: 0 };

    // each(): by id, a thousand at a time.
    for (let after = 0; ; ) {
        const connections = (await WorkspaceSsoConnection.query()
            .where('type', 'saml')
            .whereNotNull('idp_metadata_url')
            .where('id', '>', after)
            .orderBy('id')
            .limit(1000)
            .with('workspace')
            .get()) as WorkspaceSsoConnection[];
        for (const connection of connections) {
            try {
                counts[await refresher.refresh(connection)]++;
            } catch (e) {
                report(e);
                counts.failed++;
            }
        }
        if (connections.length < 1000) break;
        after = connections[connections.length - 1].id;
    }

    cmd.info(`Metadata read again: ${counts.changed} changed, ${counts.unchanged} unchanged, ${counts.failed} failed.`);

    return Command.SUCCESS;
}

export const RefreshSsoMetadata: CommandModule = { signature, description, handle };
