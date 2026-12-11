/**
 * App\Models\NetbirdPeer (app/Models/NetbirdPeer.php), table `netbird_peers`.
 *
 * A peer on a connected NetBird account as last seen, and the machine it is.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Integration } from './Integration';
import { Machine } from './Machine';

export interface NetbirdPeerAttributes {
    id: number;
    integration_id: number;
    machine_id: number | null;
    peer_id: string;
    name: string;
    hostname: string;
    ip: string | null;
    ipv6: string | null;
    dns_label: string | null;
    os: string | null;
    version: string | null;
    groups: string[] | null;
    connection_ip: string | null;
    /** whether NetBird says it's connected */
    connected: boolean | null;
    /** address, connection or hostname */
    linked_by: string | null;
    created_at_peer: Carbon | null;
    last_seen_at: Carbon | null;
    synced_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface NetbirdPeer extends NetbirdPeerAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class NetbirdPeer extends Model {
    static override table = 'netbird_peers';
    static override phpClass = 'App\\Models\\NetbirdPeer';
    static override guarded = [];
    static override casts = {
        groups: 'array',
        connected: 'boolean',
        created_at_peer: 'datetime',
        last_seen_at: 'datetime',
        synced_at: 'datetime',
    } as const;

    static readonly ADDRESS = 'address';
    static readonly CONNECTION = 'connection';
    static readonly HOSTNAME = 'hostname';

    /** The peer's NetBird IPv4 address, or its IPv6 one. */
    address(): string | null {
        return this.ip || this.ipv6 || null;
    }

    online(): boolean {
        return this.connected ?? (this.last_seen_at !== null && this.last_seen_at.gt(now().subMinutes(5)));
    }

    integration(): BelongsTo<Integration> {
        return this.belongsTo(Integration, 'integration_id', 'id');
    }

    machine(): BelongsTo<Machine> {
        return this.belongsTo(Machine, 'machine_id', 'id');
    }
}
