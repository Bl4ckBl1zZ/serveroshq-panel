/**
 * App\Support\Integrations\Servers\Server: a server at a provider, in ServerOS's words.
 * Status is one of running, starting, stopping, off, deleting or other. fixedIp is true
 * when its public IPv4 address stays through a stop, and null where the provider never
 * changes it.
 */
import { floatval, intval } from '@/server/laravel/php';

export class Server {
    constructor(
        readonly id: string,
        readonly name: string,
        readonly status: string,
        readonly type: string,
        readonly typeLabel: string,
        readonly cores: number,
        readonly memoryGb: number,
        readonly diskGb: number,
        readonly location: string,
        readonly city: string | null,
        readonly country: string | null,
        readonly ipv4: string | null,
        readonly ipv6: string | null,
        readonly architecture: string | null = null,
        readonly createdAt: string | null = null,
        readonly fixedIp: boolean | null = null,
    ) {}

    toArray(): Record<string, unknown> {
        return {
            id: this.id,
            name: this.name,
            status: this.status,
            type: this.type,
            typeLabel: this.typeLabel,
            cores: this.cores,
            memoryGb: this.memoryGb,
            diskGb: this.diskGb,
            location: this.location,
            city: this.city,
            country: this.country,
            ipv4: this.ipv4,
            ipv6: this.ipv6,
            architecture: this.architecture,
            createdAt: this.createdAt,
            fixedIp: this.fixedIp,
        };
    }

    static fromArray(data: Record<string, unknown>): Server {
        const opt = (key: string): string | null => (data[key] === undefined || data[key] === null ? null : String(data[key]));
        return new Server(
            String(data.id ?? ''),
            String(data.name ?? ''),
            String(data.status ?? 'other'),
            String(data.type ?? ''),
            String(data.typeLabel ?? ''),
            intval(data.cores ?? 0),
            floatval(data.memoryGb ?? 0),
            intval(data.diskGb ?? 0),
            String(data.location ?? ''),
            opt('city'),
            opt('country'),
            opt('ipv4'),
            opt('ipv6'),
            opt('architecture'),
            opt('createdAt'),
            data.fixedIp === undefined || data.fixedIp === null ? null : Boolean(data.fixedIp),
        );
    }
}
