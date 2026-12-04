/** App\Mcp\Tools\Service\DetectServices (detect_services): what a repository would deploy as. */
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { ValidationException } from '@/server/laravel/validation';
import { RepositoryDetector } from '@/server/support/ServiceTemplates/RepositoryDetector';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import type { McpContext } from '../../McpContext';
import { ToolError } from '../../ToolError';
import { ServiceTool } from './ServiceTool';

type Bag = Record<string, unknown>;

const PER_MINUTE = 20;

export class DetectServices extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\DetectServices';
    protected readonly toolName = 'detect_services';

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, { repository: ['required', 'string', 'max:300'] });
        const key = `mcp-detect:${context.user.id}`;
        if (await RateLimiter.tooManyAttempts(key, PER_MINUTE)) {
            throw new ToolError(`Too many repositories looked at in the last minute. Try again in ${await RateLimiter.availableIn(key)} seconds.`);
        }
        await RateLimiter.hit(key, 60);

        let found: Bag;
        try {
            found = await RepositoryDetector.make().detect(String(data.repository), context.workspace);
        } catch (e) {
            if (e instanceof ValidationException) throw new ToolError(Object.values(e.errors).flat().join(' '));
            throw e;
        }
        const template = found.template === null || found.template === undefined ? null : ServiceTemplateCatalog.make().find(String(found.template));

        return {
            ...found,
            template: template === null
                ? (found.template ?? null)
                : { slug: template.slug, name: template.name, description: template.description, port: template.port, web: template.web },
        };
    }
}
