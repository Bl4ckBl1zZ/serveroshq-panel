/**
 * App\Support\Integrations\Servers\ServerImage: a system a new server can start from. A
 * template that lives in one place says where, its own size, and whether it can run
 * the install itself (agent) and take cloud-init settings.
 */
import { ServerSize } from './ServerSize';

export class ServerImage {
    constructor(
        readonly id: string,
        readonly label: string,
        readonly os: string,
        readonly version: string | null,
        readonly architecture: string,
        readonly recommended: boolean = false,
        readonly location: string | null = null,
        readonly size: ServerSize | null = null,
        readonly agent: boolean | null = null,
        readonly cloudInit: boolean | null = null,
    ) {}

    toArray(): Record<string, unknown> {
        const out = { id: this.id, label: this.label, os: this.os, version: this.version, architecture: this.architecture, recommended: this.recommended };
        return this.location === null && this.size === null && this.agent === null && this.cloudInit === null
            ? out
            : { ...out, location: this.location, size: this.size?.toArray() ?? null, agent: this.agent, cloudInit: this.cloudInit };
    }

    static fromArray(i: Record<string, unknown>): ServerImage {
        const set = (key: string) => i[key] !== undefined && i[key] !== null;
        return new ServerImage(
            String(i.id ?? ''),
            String(i.label ?? ''),
            String(i.os ?? ''),
            set('version') ? String(i.version) : null,
            String(i.architecture ?? 'x86'),
            Boolean(i.recommended ?? false),
            set('location') ? String(i.location) : null,
            i.size !== null && typeof i.size === 'object' ? ServerSize.fromArray(i.size as Record<string, unknown>) : null,
            set('agent') ? Boolean(i.agent) : null,
            set('cloudInit') ? Boolean(i.cloudInit) : null,
        );
    }
}
