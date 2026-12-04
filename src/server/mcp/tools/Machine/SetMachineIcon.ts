/** App\Mcp\Tools\Machine\SetMachineIcon (app/Mcp/Tools/Machine/SetMachineIcon.php). */
import { Str } from '@/server/laravel/str';
import { Validator } from '@/server/laravel/validation';
import { inspectFile } from '@/server/laravel/validation/files';
import { Storage } from '@/server/storage';
import { RemoteImage } from '../../Support/RemoteImage';
import { ToolError } from '../../ToolError';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';

export class SetMachineIcon extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\SetMachineIcon';
    static override notAudited: string | null = "Cosmetic";

    name(): string {
        return "set_machine_icon";
    }

    title(): string {
        return "Set a machine’s icon";
    }

    description(): string {
        return "Sets the icon shown next to a machine in the panel, from a public https:// image URL (PNG, JPEG, WebP or GIF, up to 2 MB and 4000×4000 pixels; not SVG). ServerOS downloads it once and keeps its own copy, replacing any icon the machine had. Use the image file’s own address (not a page that shows it, and not one that redirects). Returns the new icon’s URL.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"machine": {"type": "string", "description": "The machine: its id or its name (as list_machines shows).", "maxLength": 120}, "url": {"type": "string", "description": "The image’s public https:// address.", "maxLength": 2048}}, "additionalProperties": false, "required": ["machine", "url"]} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, { machine: ['required', ServerWork.reference()], url: ['required', 'string', 'max:2048', 'url:https'] });
        const machine = await context.machine(data.machine);
        await ServerWork.throttle(context, 'icon', 20);

        const file = await new RemoteImage().fetch(String(data.url));
        const validator = Validator.make({ icon: file }, { icon: ['required', 'image', 'mimes:png,jpg,jpeg,webp,gif', 'max:2048', 'dimensions:max_width=4000,max_height=4000'] });
        if (await validator.fails()) {
            throw new ToolError('That image can’t be used: ' + validator.errors().all().join(' '));
        }

        const previous = machine.icon_path;
        // UploadedFile::store('machine-icons', 'public'): a random name with the extension its content shows.
        const extension = (await inspectFile(file)).extension;
        const stored = await Storage.disk('public').putFileAs('machine-icons', file, Str.random(40) + (extension ? `.${extension}` : ''));
        await machine.forceFill({ icon_path: stored }).save();
        if (previous !== null && previous !== undefined) {
            await Storage.disk('public').delete(previous);
        }

        return { machine: { id: machine.id, name: machine.name }, icon: machine.iconUrl() };
    }
}
