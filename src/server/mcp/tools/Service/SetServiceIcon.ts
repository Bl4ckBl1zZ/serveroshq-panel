/** App\Mcp\Tools\Service\SetServiceIcon (set_service_icon): a picture from a URL. */
import { Validator } from '@/server/laravel/validation';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import type { McpContext } from '../../McpContext';
import { RemoteImage } from '../../Support/RemoteImage';
import { ToolError } from '../../ToolError';
import { ServiceTool } from './ServiceTool';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

export class SetServiceIcon extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\SetServiceIcon';
    static override notAudited = 'Cosmetic';
    protected readonly toolName = 'set_service_icon';

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, { ...ServiceWork.serviceArguments(), url: ['required', 'string', 'max:2048', 'url:https'] } as never);
        const [machine, service] = await ServiceWork.find(context, data);
        const file = await new RemoteImage().fetch(String(data.url));
        const validator = Validator.make({ icon: file }, { icon: ['required', 'image', 'mimes:png,jpg,jpeg,webp,gif', 'max:2048', 'dimensions:max_width=4000,max_height=4000'] });
        if (await validator.fails()) throw new ToolError('That image can’t be used: ' + validator.errors().all().join(' '));
        await ServiceLabels.setIcon(machine, service, file);

        return {
            service: { key: service.key, name: service.display, machine: { id: machine.id, name: machine.name } },
            icon: ServiceLabels.iconUrl(machine, service),
        };
    }
}
