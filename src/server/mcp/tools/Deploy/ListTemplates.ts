/** App\Mcp\Tools\Deploy\ListTemplates (list_templates). */
import type { ServiceTemplate } from '@/server/support/ServiceTemplates/ServiceTemplate';
import { ServiceTemplate as Templates } from '@/server/support/ServiceTemplates/ServiceTemplate';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import type { McpContext } from '../../McpContext';
import { ToolError } from '../../ToolError';
import { DeployTool } from './DeployTool';

type Bag = Record<string, unknown>;

export class ListTemplates extends DeployTool {
    static override phpClass = 'App\\Mcp\\Tools\\Deploy\\ListTemplates';
    protected readonly toolName = 'list_templates';

    async handle(_context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            template: ['sometimes', 'string', 'max:100'],
            query: ['sometimes', 'nullable', 'string', 'max:200'],
            category: ['sometimes', 'string', 'in:' + Templates.CATEGORIES.join(',')],
            kind: ['sometimes', 'string', 'in:stack,app'],
            limit: ['sometimes', 'integer', 'min:1', 'max:150'],
            offset: ['sometimes', 'integer', 'min:0'],
        } as never);
        const catalog = ServiceTemplateCatalog.make();

        if (data.template !== undefined && data.template !== null) {
            const template = catalog.find(String(data.template).trim());
            if (template === null) throw new ToolError(`No template “${String(data.template)}”. list_templates without template lists them.`);

            return { template: ListTemplates.full(template) };
        }

        const words = String(data.query ?? '').trim().toLowerCase().split(/\s+/u).filter((w) => w !== '');
        const matches = [...catalog.all().values()].filter((t) => {
            if (data.category !== undefined && t.category !== data.category) return false;
            if (data.kind !== undefined && (t.isApp() ? 'app' : 'stack') !== data.kind) return false;
            const haystack = `${t.name} ${t.slug} ${t.description} ${t.category}`.toLowerCase();
            return words.every((word) => haystack.includes(word));
        });

        const offset = Math.trunc(Number(data.offset ?? 0));
        const limit = Math.trunc(Number(data.limit ?? 50));
        const page = matches.slice(offset, offset + limit);

        return {
            total: matches.length,
            offset,
            more: offset + page.length < matches.length,
            categories: Templates.CATEGORIES,
            templates: page.map((t) => ListTemplates.row(t)),
        };
    }

    static row(template: ServiceTemplate): Bag {
        return {
            key: template.slug,
            name: template.name,
            category: template.category,
            kind: template.isApp() ? 'app' : 'stack',
            description: template.description,
            web: template.web,
            port: template.port,
            portEditable: template.portEditable,
            needs: ListTemplates.needs(template),
        };
    }

    static full(template: ServiceTemplate): Bag {
        return {
            ...ListTemplates.row(template),
            healthPath: template.health,
            notes: template.notesFor(null),
            cloudflareUrl: template.cloudflareUrl,
            cloudflareNotes: template.cloudflareNotes,
            setupWarnings: template.setupWarnings,
            settings: template.env.map((field) => {
                const f = field as unknown as Bag;
                const fallback = String(f.default ?? '');
                const generated = fallback.startsWith('{');

                return {
                    key: f.key,
                    label: f.label,
                    hint: f.hint ?? null,
                    secret: Boolean(f.secret ?? false),
                    required: Boolean(f.required ?? false),
                    accept: Boolean(f.accept ?? false),
                    default: generated || fallback === '' ? null : fallback,
                    whenEmpty:
                        fallback === '{url}'
                            ? 'the service’s own address (https:// and its domain, when it has one)'
                            : generated && f.secret
                              ? 'generated, and shown once in deploy_template’s answer'
                              : generated
                                ? 'generated'
                                : null,
                };
            }),
            howToDeploy: template.isApp()
                ? `deploy_template with template=${template.slug}, the machine, repo (an HTTPS Git repository (public, or a private GitHub one the workspace has connected)) and optionally ref (a branch, tag or commit; the default branch otherwise), name, domain and settings in env.`
                : `deploy_template with template=${template.slug}, the machine, and optionally name` + (template.portEditable ? ', port' : '') + (template.web ? ', domain' : '') + ' and settings in env.',
        };
    }

    private static needs(template: ServiceTemplate): string[] {
        const needs = template.isApp() ? ['repo'] : [];
        for (const field of template.env) {
            const f = field as unknown as Bag;
            if (f.accept) needs.push(`env.${String(f.key)}=true (the person accepts: ${String(f.label)})`);
            else if (f.required && String(f.default ?? '') === '') needs.push(`env.${String(f.key)} (${String(f.label)})`);
        }

        return needs;
    }
}
