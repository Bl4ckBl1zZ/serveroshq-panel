/**
 * App\Models\Integration (app/Models/Integration.php), table `integrations`.
 *
 * An account at another service that a workspace connected, like a Hetzner
 * Cloud project. Its credentials are encrypted and never leave the server.
 *
 * `integration.provider` is the column (the catalogue key). PHP's provider() method,
 * which resolves the Provider object from IntegrationProviders, is integrationProvider()
 * here (provider() would shadow the column through the Proxy).
 */
import { isDeepStrictEqual } from 'node:util';
import { transaction } from '@/server/db';
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo, HasMany } from '@/server/orm/relations';
import { IntegrationApp } from './IntegrationApp';
import { IntegrationEvent } from './IntegrationEvent';
import { IntegrationIncident } from './IntegrationIncident';
import { IntegrationOperation } from './IntegrationOperation';
import { IntegrationServer } from './IntegrationServer';
import { RailwayService } from './RailwayService';
import { User } from './User';
import { Workspace } from './Workspace';
import { phpJsonEncode } from '@/server/casts/WorkflowGraph';
import { appKeyRaw, hashHmac } from '@/server/laravel/hmac';
import { app } from '@/server/laravel/container';
import type { Provider } from '@/server/support/Integrations/Provider';

export interface IntegrationAttributes {
    id: number;
    workspace_id: number;
    /** the IntegrationCatalogue key of the provider */
    provider: string;
    label: string;
    credentials: Record<string, string>;
    /** a keyed hash of the credentials, so one account isn't connected twice */
    fingerprint: string;
    /** what the provider said about the account when it was last checked */
    meta: Record<string, unknown> | null;
    /** connected or failing */
    status: string;
    last_checked_at: Carbon | null;
    last_error: string | null;
    created_by: number | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
    /** the choices made for it in ServerOS, like what pages it */
    settings: Record<string, unknown> | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface Integration extends IntegrationAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class Integration extends Model {
    static override table = 'integrations';
    static override phpClass = 'App\\Models\\Integration';
    static override guarded = [];
    static override hidden = ['credentials', 'fingerprint'];
    static override casts = {
        credentials: 'encrypted:array',
        meta: 'array',
        settings: 'array',
        last_checked_at: 'datetime',
    } as const;

    static readonly CONNECTED = 'connected';
    static readonly FAILING = 'failing';

    workspace(): BelongsTo<Workspace> {
        return this.belongsTo(Workspace, 'workspace_id', 'id');
    }

    creator(): BelongsTo<User> {
        return this.belongsTo(User, 'created_by', 'id');
    }

    servers(): HasMany<IntegrationServer> {
        return this.hasMany(IntegrationServer, 'integration_id', 'id');
    }

    operations(): HasMany<IntegrationOperation> {
        return this.hasMany(IntegrationOperation, 'integration_id', 'id');
    }

    apps(): HasMany<IntegrationApp> {
        return this.hasMany(IntegrationApp, 'integration_id', 'id');
    }

    incidents(): HasMany<IntegrationIncident> {
        return this.hasMany(IntegrationIncident, 'integration_id', 'id');
    }

    events(): HasMany<IntegrationEvent> {
        return this.hasMany(IntegrationEvent, 'integration_id', 'id');
    }

    /** The services imported from a Railway account. */
    railwayServices(): HasMany<RailwayService> {
        return this.hasMany(RailwayService, 'integration_id', 'id');
    }

    /** hash_hmac('sha256', provider."\n".json_encode(ksorted credentials), config('app.key')). */
    static fingerprintOf(provider: string, credentials: Record<string, string>): string {
        const keys = Object.keys(credentials).sort();
        const json = keys.length === 0 ? '[]' : phpJsonEncode(Object.fromEntries(keys.map((k) => [k, credentials[k]])));
        return hashHmac('sha256', provider + '\n' + json, appKeyRaw());
    }

    /**
     * PHP's provider(): the Provider for this account's key, from IntegrationProviders
     * (bound in the container when support/Integrations/IntegrationProviders loads).
     */
    integrationProvider(): Provider {
        return app.make<{ get(key: string): Provider }>('App\\Support\\Integrations\\IntegrationProviders').get(this.provider);
    }

    credential(key: string): string {
        const value = (this.credentials ?? {})[key];
        return value === null || value === undefined ? '' : String(value);
    }

    setting(key: string, fallback: unknown = null): unknown {
        return this.settings?.[key] ?? fallback;
    }

    /**
     * Changes an account's settings with its row locked, from what's kept at that moment, so
     * two writers that each change their own key (the allowed paths, the versions apps run
     * with) never undo each other.
     *
     * `change` is given the account as it's kept now, and returns all its settings.
     */
    static async changeSettings(id: number, change: (integration: Integration) => Record<string, unknown> | Promise<Record<string, unknown>>): Promise<void> {
        await transaction(async () => {
            const integration = await Integration.query().lockForUpdate().find(id);
            if (integration === null) return;
            const settings = await change(integration);
            if (!isDeepStrictEqual(settings, integration.settings ?? {})) {
                await integration.forceFill({ settings }).save();
            }
        });
    }
}
