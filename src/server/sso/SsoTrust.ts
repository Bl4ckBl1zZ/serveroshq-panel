/**
 * App\Sso\SsoTrust (app/Sso/SsoTrust.php): who a connection takes its word from: the issuer and
 * client, or the entity ID and signing certificates. People linked under one set aren't handed to
 * another. When anything joins the set, however it got there, accounts with a way in of their own
 * are unlinked and prove themselves again at their next sign-in.
 */
import { createHash } from 'node:crypto';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { SsoIdentity } from './models/SsoIdentity';
import type { WorkspaceSsoConnection } from './models/WorkspaceSsoConnection';
import { SsoSignIn } from './SsoSignIn';

const filled = (value: unknown): boolean => value !== null && value !== undefined && String(value).trim() !== '';

export class SsoTrust {
    static phpClass = 'App\\Sso\\SsoTrust';

    static anchors(connection: WorkspaceSsoConnection): string[] {
        if (connection.isOidc()) {
            return [
                ...(filled(connection.issuer) ? ['issuer:' + connection.issuer] : []),
                ...(filled(connection.client_id) ? ['client:' + connection.client_id] : []),
            ];
        }

        return [
            ...(filled(connection.idp_entity_id) ? ['entity:' + connection.idp_entity_id] : []),
            ...(connection.idp_certificates ?? []).map((certificate) => 'certificate:' + createHash('sha256').update(certificate).digest('hex')),
        ];
    }

    /** What people were last linked under. Read it before changing the connection. */
    static proved(connection: WorkspaceSsoConnection): string[] {
        return connection.proved_trust ?? SsoTrust.anchors(connection);
    }

    /**
     * Call after the change is saved, with what was proved before it. A connection that can't sign
     * anyone in yet keeps the last set, so emptying a field first and filling it in later is no way
     * round. Returns how many accounts were unlinked.
     */
    static async settle(connection: WorkspaceSsoConnection, proved: string[], bySystem = false): Promise<number> {
        let unlinked = 0;
        if (connection.isConfigured()) {
            const current = SsoTrust.anchors(connection);
            if (current.some((anchor) => !proved.includes(anchor))) {
                for (const identity of (await connection.identities().with('user').get()) as SsoIdentity[]) {
                    if (await SsoSignIn.needsProof(await identity.related<User>('user'), connection)) {
                        await identity.delete();
                        unlinked++;
                    }
                }
            }
            proved = current;
        }

        if (JSON.stringify(connection.proved_trust ?? null) !== JSON.stringify(proved)) {
            await connection.forceFill({ proved_trust: proved }).saveQuietly();
        }
        if (unlinked > 0) {
            const workspace = await connection.related<Workspace>('workspace');
            if (bySystem) {
                await Activity.system(workspace, 'sso.identities_reset', connection.name, null, { count: unlinked });
            } else {
                await Activity.record(workspace, 'sso.identities_reset', connection.name, null, null, { count: unlinked });
            }
        }

        return unlinked;
    }
}
