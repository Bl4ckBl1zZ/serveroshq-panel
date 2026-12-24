/**
 * App\Support\Integrations\Servers\ServerPlans: what a new server can be: where, how big,
 * which system, which SSH keys.
 */
import { floatval, intval } from '@/server/laravel/php';
import { __ } from '@/server/laravel/translator';
import { ServerImage } from './ServerImage';
import { ServerLocation } from './ServerLocation';
import { type ServerPrice, ServerType } from './ServerType';
import { SshKey } from './SshKey';

type Row = Record<string, unknown>;

function values(value: unknown): unknown[] {
    if (Array.isArray(value)) return value;
    return value !== null && typeof value === 'object' ? Object.values(value) : value === undefined || value === null ? [] : [value];
}

export class ServerPlans {
    constructor(
        readonly locations: ServerLocation[],
        readonly types: ServerType[],
        readonly images: ServerImage[],
        readonly keys: SshKey[],
        readonly currency: string,
    ) {}

    type(name: string): ServerType | null {
        return this.types.find((type) => type.name === name) ?? null;
    }

    image(id: string, architecture: string | null = null): ServerImage | null {
        return this.images.find((image) => image.id === id && (architecture === null || image.architecture === architecture)) ?? null;
    }

    location(name: string): ServerLocation | null {
        return this.locations.find((location) => location.name === name) ?? null;
    }

    /** Why a server can't be made like this, by the choice to change. */
    refusals(location: string, type: string, image: string, keys: string[] = []): { location?: string; type?: string; image?: string; keys?: string } {
        const picked = this.type(type);
        const system = this.image(image, picked?.architecture ?? null);
        const known = this.keys.map((key) => key.id);

        return {
            ...(this.location(location) === null ? { location: __('Pick a location from the list.') } : {}),
            ...(picked === null || !picked.locations.includes(location) ? { type: __('That server type can’t be made in this location. Pick another.') } : {}),
            ...(system === null || (picked !== null && system.architecture !== picked.architecture) ? { image: __('That system doesn’t run on this server type. Pick another.') } : {}),
            ...(keys.some((key) => !known.includes(key)) ? { keys: __('One of the SSH keys isn’t in this project any more.') } : {}),
        };
    }

    static fromArray(data: Row): ServerPlans {
        const list = (key: string): Row[] => values(data[key]).filter((v): v is Row => v !== null && typeof v === 'object');
        const opt = (row: Row, key: string) => (row[key] === undefined || row[key] === null ? null : String(row[key]));
        return new ServerPlans(
            list('locations').map((l) => new ServerLocation(String(l.name ?? ''), String(l.city ?? ''), String(l.country ?? ''), opt(l, 'zone'))),
            list('types').map(
                (t) =>
                    new ServerType(
                        String(t.name ?? ''),
                        String(t.label ?? ''),
                        intval(t.cores ?? 0),
                        floatval(t.memoryGb ?? 0),
                        intval(t.diskGb ?? 0),
                        String(t.cpu ?? 'shared'),
                        String(t.architecture ?? 'x86'),
                        String(t.storage ?? 'local'),
                        values(t.locations).map(String),
                        Object.fromEntries(
                            Object.entries((t.prices ?? {}) as Record<string, Row>).map(([at, p]): [string, ServerPrice] => [at, { monthly: floatval(p?.monthly ?? 0), hourly: floatval(p?.hourly ?? 0) }]),
                        ),
                    ),
            ),
            list('images').map((i) => ServerImage.fromArray(i)),
            list('keys').map((k) => new SshKey(String(k.id ?? ''), String(k.name ?? ''), opt(k, 'fingerprint'))),
            String(data.currency ?? 'EUR'),
        );
    }

    toArray(): Record<string, unknown> {
        return {
            locations: this.locations.map((l) => l.toArray()),
            types: this.types.map((t) => t.toArray()),
            images: this.images.map((i) => i.toArray()),
            keys: this.keys.map((k) => k.toArray()),
            currency: this.currency,
        };
    }
}
