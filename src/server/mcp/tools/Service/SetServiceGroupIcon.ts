/** App\Mcp\Tools\Service\SetServiceGroupIcon (set_service_group_icon): a picture from a URL. */
import { Str } from '@/server/laravel/str';
import { Validator } from '@/server/laravel/validation';
import { inspectFile } from '@/server/laravel/validation/files';
import { Storage } from '@/server/storage';
import type { McpContext } from '../../McpContext';
import { RemoteImage } from '../../Support/RemoteImage';
import { ToolError } from '../../ToolError';
import { ServiceGroups } from './ServiceGroups';
import { ServiceTool } from './ServiceTool';
import { ServiceWork } from './ServiceWork';

type Bag = Record<string, unknown>;

export class SetServiceGroupIcon extends ServiceTool {
    static override phpClass = 'App\\Mcp\\Tools\\Service\\SetServiceGroupIcon';
    static override notAudited = 'Cosmetic';
    protected readonly toolName = 'set_service_group_icon';

    async handle(context: McpContext, args: Bag): Promise<Bag> {
        const data = await this.validate(args, {
            machine: ['required', ServiceWork.reference()],
            group: ['required', ServiceWork.reference()],
            url: ['required', 'string', 'max:2048', 'url:https'],
        } as never);
        const machine = await context.machine(data.machine);
        const group = await ServiceGroups.find(machine, data.group);
        const file = await new RemoteImage().fetch(String(data.url));
        const validator = Validator.make({ icon: file }, { icon: ['required', 'image', 'mimes:png,jpg,jpeg,webp,gif', 'max:2048', 'dimensions:max_width=4000,max_height=4000'] });
        if (await validator.fails()) throw new ToolError('That image can’t be used: ' + validator.errors().all().join(' '));

        const previous = group.icon_path;
        // UploadedFile::store("service-icons/{id}", 'public'): a random name with the extension its content shows.
        const extension = (await inspectFile(file)).extension;
        const stored = await Storage.disk('public').putFileAs(`service-icons/${machine.id}`, file, Str.random(40) + (extension ? `.${extension}` : ''));
        await group.forceFill({ icon_path: stored }).save();
        if (previous !== null && previous !== undefined) await Storage.disk('public').delete(previous);

        return {
            group: { id: group.id, name: group.name, machine: { id: machine.id, name: machine.name } },
            icon: Storage.disk('public').url(stored),
        };
    }
}
