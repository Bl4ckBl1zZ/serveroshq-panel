/** App\Mcp\Tools\Service\UnhideService (unhide_service). */
import type { McpContext } from '../../McpContext';
import { ServiceTool } from './ServiceTool';
import { ServiceVisibility } from './ServiceVisibility';

export class UnhideService extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\UnhideService';
    protected readonly toolName = 'unhide_service';

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        return ServiceVisibility.apply(context, await this.validate(args, ServiceVisibility.rules() as never), false);
    }
}
