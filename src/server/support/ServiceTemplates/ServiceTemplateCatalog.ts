/**
 * App\Support\ServiceTemplates\ServiceTemplateCatalog (app/Support/ServiceTemplates/ServiceTemplateCatalog.php).
 *
 * PHP required resources/service-templates/*.php. templates.json holds the same arrays, by
 * slug in glob order, as PHP wrote them (port/scripts/make-templates-json.php); it is where
 * templates are added and changed now. `files_from` names files read from
 * resources/service-templates instead, for a template whose files are run and tested on their own.
 */
import { app } from '@/server/laravel/container';
import type { Machine } from '@/server/models/Machine';
import { NotPortedError } from '@/server/models/hooks/notPorted';
import { ServiceTemplate } from './ServiceTemplate';
import templateData from './templates.json';

export interface MarketingTemplate {
    slug: string;
    name: string;
    icon: string;
    category: string;
    description: string;
    fromRepo: boolean;
    cloudflareUrl: string | null;
}

export class ServiceTemplateCatalog {
    static readonly phpClass = 'App\\Support\\ServiceTemplates\\ServiceTemplateCatalog';

    static readonly FEATURED = [
        'postgres', 'redis', 'mysql', 'mongodb', 'n8n', 'grafana', 'nextcloud',
        'uptime-kuma', 'ghost', 'wordpress', 'plausible', 'umami', 'mattermost',
        'gitea', 'minio', 'vaultwarden', 'ollama', 'home-assistant', 'meilisearch',
        'metabase', 'keycloak', 'nocodb', 'appsmith', 'directus', 'strapi',
        'mariadb', 'rabbitmq', 'elasticsearch', 'jellyfin', 'immich', 'listmonk',
        'pocketbase', 'authentik', 'portainer', 'valkey', 'clickhouse',
        'excalidraw', 'ntfy', 'matomo',
    ];

    private templates: Map<string, ServiceTemplate> | null = null;

    constructor(private readonly directory: string | null = null) {}

    /** app(ServiceTemplateCatalog::class): a test can bind another catalog under the PHP class name. */
    static make(): ServiceTemplateCatalog {
        return app.make<ServiceTemplateCatalog>(ServiceTemplateCatalog.phpClass, () => new ServiceTemplateCatalog());
    }

    /** Every template by slug, ordered by category then name. */
    all(): Map<string, ServiceTemplate> {
        if (this.templates !== null) return this.templates;
        if (this.directory !== null) {
            throw new NotPortedError('ServiceTemplateCatalog with a template directory (PHP template files can only be read from templates.json)');
        }

        const templates = Object.entries(templateData as Record<string, Record<string, unknown>>).map(([slug, data]) => ServiceTemplate.fromArray(slug, data));
        const rank = (t: ServiceTemplate) => (ServiceTemplate.CATEGORIES as readonly string[]).indexOf(t.category);
        // uasort is stable; [category index, name] <=> [...].
        templates.sort((a, b) => rank(a) - rank(b) || phpStringCompare(a.name, b.name));

        return (this.templates = new Map(templates.map((t) => [t.slug, t])));
    }

    forMarketing(): MarketingTemplate[] {
        return [...this.all().values()].map((template) => ({
            slug: template.slug,
            name: template.name,
            icon: template.icon,
            category: template.category,
            description: template.description,
            fromRepo: template.kind === ServiceTemplate.KIND_APP,
            cloudflareUrl: template.cloudflareUrl,
        }));
    }

    search(query: string, limit = 5): MarketingTemplate[] {
        query = query.trim().toLowerCase();
        if (query === '') return [];

        const matches: [[number, number, number, string], MarketingTemplate][] = [];
        for (const template of this.forMarketing()) {
            const name = template.name.toLowerCase();
            const slug = template.slug;
            const rank =
                name === query || slug === query
                    ? 0
                    : name.startsWith(query) || slug.startsWith(query)
                      ? 1
                      : name.includes(query) || slug.includes(query)
                        ? 2
                        : template.description.toLowerCase().includes(query)
                          ? 3
                          : null;
            if (rank === null) continue;
            const featured = ServiceTemplateCatalog.FEATURED.indexOf(slug);
            matches.push([[rank, featured === -1 ? Number.MAX_SAFE_INTEGER : featured, [...name].length, name], template]);
        }

        matches.sort(([a], [b]) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || phpStringCompare(a[3], b[3]));

        return matches.slice(0, limit).map(([, template]) => template);
    }

    find(slug: string): ServiceTemplate | null {
        return this.all().get(slug) ?? null;
    }

    toPageProps(machine: Machine | null = null): Record<string, unknown>[] {
        return [...this.all().values()].map((t) => t.toPageProps(machine));
    }
}

const NUMERIC = /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/;

/** PHP 8 string <=> string: numeric strings compare as numbers, the rest byte by byte. */
function phpStringCompare(a: string, b: string): number {
    if (NUMERIC.test(a) && NUMERIC.test(b)) return Math.sign(Number(a) - Number(b));
    return Math.sign(Buffer.compare(Buffer.from(a), Buffer.from(b)));
}
