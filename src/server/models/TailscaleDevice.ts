/**
 * App\Models\TailscaleDevice (app/Models/TailscaleDevice.php), table `tailscale_devices`.
 *
 * A device on a connected tailnet as last seen, and the machine it is.
 */
import type { Carbon } from '@/server/laravel/carbon';
import { isIPv4 } from 'node:net';
import { now } from '@/server/laravel/clock';
import { Model } from '@/server/orm/Model';
import type { BelongsTo } from '@/server/orm/relations';
import { Integration } from './Integration';
import { Machine } from './Machine';

export interface TailscaleDeviceAttributes {
    id: number;
    integration_id: number;
    machine_id: number | null;
    /** the device's nodeId (its legacy id when there's none) */
    device_id: string;
    /** the MagicDNS name */
    name: string;
    hostname: string;
    addresses: string[] | null;
    tags: string[] | null;
    os: string | null;
    client_version: string | null;
    authorized: boolean;
    external: boolean;
    /** whether Tailscale says it's connected to its control server */
    connected: boolean | null;
    endpoints: string[] | null;
    /** joined, address or hostname */
    linked_by: string | null;
    created_at_tailnet: Carbon | null;
    last_seen_at: Carbon | null;
    synced_at: Carbon | null;
    created_at: Carbon | null;
    updated_at: Carbon | null;
}

// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
export interface TailscaleDevice extends TailscaleDeviceAttributes {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
export class TailscaleDevice extends Model {
    static override table = 'tailscale_devices';
    static override phpClass = 'App\\Models\\TailscaleDevice';
    static override guarded = [];
    static override casts = {
        addresses: 'array',
        tags: 'array',
        endpoints: 'array',
        authorized: 'boolean',
        external: 'boolean',
        connected: 'boolean',
        created_at_tailnet: 'datetime',
        last_seen_at: 'datetime',
        synced_at: 'datetime',
    } as const;

    static readonly JOINED = 'joined';
    static readonly ADDRESS = 'address';
    static readonly HOSTNAME = 'hostname';

    /** The device's Tailscale IPv4 address, or its first address. */
    address(): string | null {
        const addresses = this.addresses ?? [];
        for (const address of addresses) {
            if (typeof address === 'string' && isIPv4(address)) return address;
        }
        return addresses[0] ?? null;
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
