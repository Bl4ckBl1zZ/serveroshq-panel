/**
 * App\Support\ServiceTemplates\ServiceTemplate (app/Support/ServiceTemplates/ServiceTemplate.php).
 */
import fs from 'node:fs';
import { resourcePath } from '@/server/laravel/paths';
import type { Machine } from '@/server/models/Machine';
import { DaemonFacts } from '@/server/support/DaemonFacts';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { HostControl } from '@/server/support/Deploys/HostControl';

export interface ServiceTemplateEnvField {
    key: string;
    label: string;
    default?: string;
    secret?: boolean;
    hint?: string;
    required?: boolean;
    accept?: boolean;
}

/** InvalidArgumentException from fromArray(). */
export class InvalidArgumentException extends Error {}

export class ServiceTemplate {
    static readonly phpClass = 'App\\Support\\ServiceTemplates\\ServiceTemplate';

    static readonly KIND_COMPOSE = 'compose';
    static readonly KIND_APP = 'app';
    // A prebuilt image: nothing fetched or built, one release at a time like an app.
    static readonly KIND_IMAGE = 'image';
    // An app template with no Dockerfile of its own: Railpack works out the build.
    static readonly BUILD_RAILPACK = 'railpack';
    static readonly CATEGORIES = ['Apps', 'Databases', 'Infrastructure', 'Self-hosted', 'Game servers'] as const;

    constructor(
        readonly slug: string,
        readonly name: string,
        readonly category: string,
        readonly description: string,
        readonly icon: string,
        readonly kind: string,
        readonly port: number,
        readonly web: boolean,
        readonly portEditable: boolean,
        readonly health: string | null,
        readonly env: ServiceTemplateEnvField[],
        readonly files: Record<string, string>,
        readonly dockerfile: string | null,
        readonly notes: string | null,
        readonly healthRetries: number | null = null,
        readonly compose: string | null = null,
        readonly build: string | null = null,
        readonly cloudflareUrl: string | null = null,
        readonly cloudflareNotes: string | null = null,
        readonly setupWarnings: string[] = [],
    ) {}

    static fromArray(slug: string, data: Record<string, unknown>): ServiceTemplate {
        for (const key of ['name', 'category', 'description', 'icon', 'kind', 'port']) {
            if (data[key] === undefined || data[key] === null) throw new InvalidArgumentException(`Service template ${slug} is missing ${key}.`);
        }

        const kind = String(data.kind);
        if (![ServiceTemplate.KIND_COMPOSE, ServiceTemplate.KIND_APP, ServiceTemplate.KIND_IMAGE].includes(kind)) {
            throw new InvalidArgumentException(`Service template ${slug} has unknown kind ${kind}.`);
        }
        if (!(ServiceTemplate.CATEGORIES as readonly unknown[]).includes(data.category)) {
            throw new InvalidArgumentException(`Service template ${slug} has unknown category ${String(data.category)}.`);
        }

        // PHP's [] decodes to a JSON array: no files.
        const rawFiles = data.files ?? {};
        const files: Record<string, string> = {};
        // Files kept as files in resources/service-templates, where they are run and tested too: name => path.
        for (const [name, file] of Object.entries((data.files_from ?? {}) as Record<string, string>)) {
            files[name] = fs.readFileSync(resourcePath(`service-templates/${file}`), 'utf8');
        }
        Object.assign(files, Array.isArray(rawFiles) ? {} : rawFiles);
        if (kind === ServiceTemplate.KIND_COMPOSE && files['compose.yaml'] === undefined) {
            throw new InvalidArgumentException(`Service template ${slug} needs a compose.yaml.`);
        }
        const rawEnv = data.env ?? [];
        const env = (Array.isArray(rawEnv) ? rawEnv : Object.values(rawEnv as object)) as ServiceTemplateEnvField[];
        const isset = (key: string) => data[key] !== undefined && data[key] !== null;

        return new ServiceTemplate(
            slug,
            String(data.name),
            String(data.category),
            String(data.description),
            String(data.icon),
            kind,
            Math.trunc(Number(data.port)),
            Boolean(data.web ?? false),
            Boolean(data.port_editable ?? true),
            isset('health') ? String(data.health) : null,
            env,
            files,
            isset('dockerfile') ? String(data.dockerfile) : null,
            isset('notes') ? String(data.notes) : null,
            isset('health_retries') ? Math.trunc(Number(data.health_retries)) : null,
            kind === ServiceTemplate.KIND_APP && isset('compose') ? String(data.compose) : null,
            kind === ServiceTemplate.KIND_APP && (data.build ?? null) === ServiceTemplate.BUILD_RAILPACK ? ServiceTemplate.BUILD_RAILPACK : null,
            isset('cloudflare_url') ? String(data.cloudflare_url) : null,
            isset('cloudflare_notes') ? String(data.cloudflare_notes) : null,
            [...((data.setup_warnings ?? []) as string[])],
        );
    }

    notesFor(machine: Machine | null): string | null {
        if (this.notes === null) return null;
        return this.notes.replaceAll('{bridge}', machine !== null ? DaemonFacts.dockerBridge(machine.facts ?? {}) : 'Docker’s bridge address');
    }

    isApp(): boolean {
        return this.kind === ServiceTemplate.KIND_APP;
    }

    /** A prebuilt image, run as an app: no repository. */
    isImage(): boolean {
        return this.kind === ServiceTemplate.KIND_IMAGE;
    }

    /** Built by Railpack from the repository's files, with no Dockerfile. */
    railpack(): boolean {
        return this.build === ServiceTemplate.BUILD_RAILPACK;
    }

    /** Needs the build settings that only newer daemons read. */
    needsDeployBuild(): boolean {
        return this.isImage() || this.railpack();
    }

    /** An app that runs the Compose file in its own repository, not a Dockerfile. */
    composeFromRepo(): boolean {
        return this.compose !== null;
    }

    controlsHost(): boolean {
        // A repository's own Compose file can ask for anything (privileged, the Docker socket, the host's disk).
        if (this.composeFromRepo()) return true;

        return HostControl.inFiles([...Object.values(this.files), this.dockerfile ?? '']);
    }

    toPageProps(machine: Machine | null = null): Record<string, unknown> {
        const generated = (field: ServiceTemplateEnvField) => (field.default ?? '').startsWith('{');
        return {
            slug: this.slug,
            name: this.name,
            category: this.category,
            description: this.description,
            icon: this.icon,
            kind: this.kind,
            cloudflareUrl: this.cloudflareUrl,
            cloudflareNotes: this.cloudflareNotes,
            setupWarnings: this.setupWarnings,
            port: this.port,
            web: this.web,
            portEditable: this.portEditable,
            health: this.health,
            compose: this.compose,
            build: this.isImage()
                ? 'image'
                : this.railpack()
                  ? 'railpack'
                  : this.composeFromRepo()
                    ? 'compose'
                    : this.isApp()
                      ? this.dockerfile === 'Dockerfile'
                          ? 'dockerfile'
                          : 'template'
                      : null,
            needsUpdate: machine !== null && this.needsDeployBuild() && !DaemonJobQueue.canDeployBuild(machine),
            notes: this.notesFor(machine),
            env: this.env.map((field) => ({
                key: field.key,
                label: field.label,
                hint: field.hint ?? null,
                secret: Boolean(field.secret ?? false),
                required: Boolean(field.required ?? false),
                accept: Boolean(field.accept ?? false),
                generated: generated(field),
                default: generated(field) ? '' : (field.default ?? ''),
            })),
        };
    }
}
