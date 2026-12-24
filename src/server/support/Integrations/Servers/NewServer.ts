/**
 * App\Support\Integrations\Servers\NewServer: a server to make. Providers with fixed types
 * use type and keys (SSH key ids kept at the provider); providers that size by hand use
 * size, and the cloud-init settings.
 */
import { ServerSize } from './ServerSize';

export interface NewServerInput {
    name: string;
    location: string;
    type: string;
    image: string;
    keys?: string[];
    size?: ServerSize | null;
    user?: string | null;
    publicKeys?: string[];
    address?: string | null;
    gateway?: string | null;
}

export class NewServer {
    /**
     * What a server can be called, as a `regex:` rule's pattern. Both cases are spelled out:
     * JavaScript's `iu` also matches "ſ" for s, which PHP's `i` alone doesn't.
     */
    static readonly NAME = '/^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?$/D';

    readonly name: string;
    readonly location: string;
    readonly type: string;
    readonly image: string;
    readonly keys: string[];
    readonly size: ServerSize | null;
    readonly user: string | null;
    readonly publicKeys: string[];
    readonly address: string | null;
    readonly gateway: string | null;

    constructor(input: NewServerInput) {
        this.name = input.name;
        this.location = input.location;
        this.type = input.type;
        this.image = input.image;
        this.keys = input.keys ?? [];
        this.size = input.size ?? null;
        this.user = input.user ?? null;
        this.publicKeys = input.publicKeys ?? [];
        this.address = input.address ?? null;
        this.gateway = input.gateway ?? null;
    }

    toArray(): Record<string, unknown> {
        const all: Record<string, unknown> = {
            name: this.name,
            location: this.location,
            type: this.type,
            image: this.image,
            keys: this.keys,
            size: this.size?.toArray() ?? null,
            user: this.user,
            public_keys: this.publicKeys,
            address: this.address,
            gateway: this.gateway,
        };
        return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== null && !(Array.isArray(v) && v.length === 0)));
    }

    static fromArray(data: Record<string, unknown>): NewServer {
        const list = (v: unknown): string[] => (Array.isArray(v) ? v : v !== null && typeof v === 'object' ? Object.values(v) : v === undefined || v === null ? [] : [v]).map(String);
        const set = (key: string) => data[key] !== undefined && data[key] !== null;
        return new NewServer({
            name: String(data.name ?? ''),
            location: String(data.location ?? ''),
            type: String(data.type ?? ''),
            image: String(data.image ?? ''),
            keys: list(data.keys),
            size: data.size !== null && typeof data.size === 'object' ? ServerSize.fromArray(data.size as Record<string, unknown>) : null,
            user: set('user') ? String(data.user) : null,
            publicKeys: list(data.public_keys),
            address: set('address') ? String(data.address) : null,
            gateway: set('gateway') ? String(data.gateway) : null,
        });
    }
}
