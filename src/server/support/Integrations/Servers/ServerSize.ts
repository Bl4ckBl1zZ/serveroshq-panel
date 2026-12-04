/**
 * App\Support\Integrations\Servers\ServerSize: a size picked by hand, for providers
 * without fixed server types (Proxmox VE): CPU cores, memory and the boot disk.
 */
import { floatval, intval } from '@/server/laravel/php';
import type { Server } from './Server';

export class ServerSize {
    constructor(
        readonly cores: number,
        readonly memoryGb: number,
        readonly diskGb: number,
    ) {}

    memoryMb(): number {
        return Math.round(this.memoryGb * 1024);
    }

    label(): string {
        const memory = this.memoryGb % 1 === 0 ? String(Math.trunc(this.memoryGb)) : this.memoryGb.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
        return `${this.cores} vCPU · ${memory} GB · ${this.diskGb} GB`;
    }

    toArray(): { cores: number; memoryGb: number; diskGb: number } {
        return { cores: this.cores, memoryGb: this.memoryGb, diskGb: this.diskGb };
    }

    static fromArray(data: Record<string, unknown>): ServerSize {
        return new ServerSize(intval(data.cores ?? 0), floatval(data.memoryGb ?? 0), intval(data.diskGb ?? 0));
    }

    static of(server: Server): ServerSize {
        return new ServerSize(server.cores, server.memoryGb, server.diskGb);
    }
}
