/**
 * Telling a revoked token from a role that doesn't allow a change. Railway answers both with
 * "Not Authorized", so after a refusal the token is checked the way Check again checks it (the
 * provider's verify), and the account is marked failing as Check again marks it
 * (CloudServers.failed()). The sync (RailwaySync) and every change (RailwayActions,
 * RailwayCreate) use this.
 *
 *   await RailwayToken.check(integration);   // throws the token's words when Railway turned it down
 *   throw await RailwayToken.refusal(integration, e, __('Railway didn’t let this token do that. …'));
 *   await RailwayToken.mutate(integration, client, RailwayRestartDeployment, { id });
 */
import { __ } from '@/server/laravel/translator';
import type { Integration } from '@/server/models/Integration';
import type { Row } from '../cloud';
import { IntegrationFailed } from '../IntegrationFailed';
import { CloudServers } from '../Servers/CloudServers';
import type { RailwayClient } from './RailwayClient';

export const RailwayToken = {
    /** Check again's check. A failure (but a rate limit) is kept on the account as Check again keeps it. @throws IntegrationFailed what it failed with */
    async check(integration: Integration): Promise<void> {
        try {
            await integration.integrationProvider().verify(integration.credentials ?? {});
        } catch (e) {
            if (e instanceof IntegrationFailed && e.reason !== IntegrationFailed.RATE_LIMITED) await CloudServers.failed(integration, e);
            throw e;
        }
    },

    /** check(): what Railway turned the token down with (the account is failing now), or null when it took it or couldn't say. */
    async turnedDown(integration: Integration): Promise<IntegrationFailed | null> {
        try {
            await RailwayToken.check(integration);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            if (e.refusedCredentials() || e.reason === IntegrationFailed.PERMISSION) return e;
        }

        return null;
    },

    /**
     * What to throw after a change Railway refused with "Not Authorized" (`refused`): the token's
     * words when Railway turned the token down (turnedDown()), else `words` about the role.
     * Anything that isn't a PERMISSION refusal comes back as it was.
     */
    async refusal(integration: Integration, refused: IntegrationFailed, words: string): Promise<IntegrationFailed> {
        if (refused.reason !== IntegrationFailed.PERMISSION) return refused;

        return (await RailwayToken.turnedDown(integration)) ?? new IntegrationFailed(words, IntegrationFailed.PERMISSION, refused.status);
    },

    /** A change: its `data`, or Railway's "Not Authorized" as the token's role unless the token itself was turned down (refusal()). @throws IntegrationFailed */
    async mutate(integration: Integration, client: RailwayClient, document: string, variables: Row): Promise<Row> {
        try {
            return await client.mutate(document, variables);
        } catch (e) {
            if (e instanceof IntegrationFailed && e.reason === IntegrationFailed.PERMISSION) {
                throw await RailwayToken.refusal(integration, e, __('Railway didn’t let this token do that. Its role in the Railway workspace may not allow it.'));
            }
            throw e;
        }
    },
};
