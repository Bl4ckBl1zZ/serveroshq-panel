/**
 * App\Models\IntegrationServer (app/Models/IntegrationServer.php), table `integration_servers`.
 *
 * A server in a connected cloud account, as ServerOS last saw it, and the
 * machine it is linked to once one matches it.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { DaemonEnrolment } from './DaemonEnrolment';
import { Integration } from './Integration';
import { Machine } from './Machine';

export interface IntegrationServerAttributes {
    id: number;
    integration_id: number;
    machine_id: number | null;
    /** the join token a server made from ServerOS installs with */
    daemon_enrolment_id: number | null;
    /** the provider's id */
    server_id: string;
    name: string;
    /** Server::toArray() from the last sync */
    details: Record<string, unknown> | null;
    synced_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface IntegrationServer extends IntegrationServerAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class IntegrationServer extends Model {
    static override table = 'integration_servers';
    static override phpClass = 'App\\Models\\IntegrationServer';
    static override guarded = [];
    static override casts = {
        details: 'array',
        synced_at: 'datetime',
    } as const;

    integration(): BelongsTo<Integration> {
        return this.belongsTo(Integration, 'integration_id', 'id');
    }

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }

    enrolment(): BelongsTo<DaemonEnrolment> {
        return this.belongsTo(DaemonEnrolment, 'daemon_enrolment_id', 'id');
    }
}
