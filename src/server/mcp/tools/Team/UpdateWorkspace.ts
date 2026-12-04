/** App\Mcp\Tools\Team\UpdateWorkspace (update_workspace): rename the workspace or change its logo. */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import type { UploadedFile } from '@/server/http/Request';
import { Str } from '@/server/laravel/str';
import { Validator } from '@/server/laravel/validation';
import { inspectFile } from '@/server/laravel/validation/files';
import { Storage } from '@/server/storage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import type { McpContext } from '../../McpContext';
import { Schema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { RemoteImage } from '../../Support/RemoteImage';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';

export class UpdateWorkspace extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Team\\UpdateWorkspace';

    name(): string {
        return 'update_workspace';
    }

    title(): string {
        return 'Rename the workspace or change its logo';
    }

    description(): string {
        return (
            'Changes how the workspace appears to everyone in it, as Settings › General does: its `name` (up to 255 characters), and its logo, either from `logo_url` (a public https:// image: PNG, JPEG, WebP or GIF, up to 2 MB and 4000×4000 pixels, not SVG; ServerOS downloads it once and keeps its own copy, replacing the old logo) or removed with `remove_logo`. ' +
            'Give at least one. The workspace’s address (its subdomain) can’t be changed. Everyone in the workspace sees the change, so check the new name or logo with the person first. Returns the workspace as it is now.'
        );
    }

    override inputSchema(): Record<string, unknown> {
        return Schema.object({
            name: Schema.string('A new name for the workspace.', null, 255),
            logo_url: Schema.string('A public https:// address of an image to use as the logo.', null, 2048),
            remove_logo: Schema.boolean('true to remove the logo (the workspace’s initial is shown instead).'),
        });
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override permission(): WorkspacePermission {
        return WorkspacePermission.ManageSettings;
    }

    override idempotent(): boolean {
        return true;
    }

    override openWorld(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        if ('slug' in args || 'address' in args) {
            throw new ToolError('The workspace’s address can’t be changed. Nothing was changed.');
        }
        if (typeof args.name === 'string') {
            args = { ...args, name: args.name.trim() };
        }
        const data = await this.validate(
            args,
            {
                name: ['sometimes', 'required', 'string', 'max:255'],
                logo_url: ['nullable', 'string', 'max:2048', 'url:https', 'prohibited_if_accepted:remove_logo'],
                remove_logo: ['nullable', 'boolean'],
            },
            {
                'name.required': 'The name can’t be empty.',
                'logo_url.prohibited_if_accepted': 'Give a logo_url or remove_logo, not both.',
            },
        );
        const removeLogo = !(data.remove_logo === undefined || data.remove_logo === null || data.remove_logo === false || data.remove_logo === 0 || data.remove_logo === '0');
        const logoUrl = (data.logo_url as string | null | undefined) ?? null;
        if (data.name === undefined && logoUrl === null && !removeLogo) {
            throw new ToolError('Say what to change: a new name, a logo_url, or remove_logo.');
        }

        const workspace = context.workspace;
        const changed: string[] = [];

        const file = logoUrl === null ? null : await this.logo(logoUrl);

        if (data.name !== undefined && data.name !== workspace.name) {
            const before = workspace.name;
            await workspace.update({ name: data.name });
            await context.record('workspace.rename', workspace.name, null, { from: before });
            changed.push('name');
        }

        if (file !== null) {
            const previous = workspace.logo_path;
            // UploadedFile::store('workspace-logos', 'public'): Str::random(40) plus the extension guessed from the content.
            const extension = (await inspectFile(file)).extension;
            const path = await Storage.disk('public').putFileAs('workspace-logos', file, Str.random(40) + (extension ? `.${extension}` : ''));
            await workspace.forceFill({ logo_path: path }).save();
            if (previous !== null && previous !== undefined) {
                await Storage.disk('public').delete(previous);
            }
            await context.record('workspace.logo');
            changed.push('logo');
        } else if (removeLogo && workspace.logo_path != null) {
            await Storage.disk('public').delete(workspace.logo_path);
            await workspace.forceFill({ logo_path: null }).save();
            await context.record('workspace.logo_remove');
            changed.push('logo');
        }

        if (changed.length === 0) {
            AuditContext.nothingChanged();
        }

        return {
            workspace: {
                id: workspace.id,
                name: workspace.name,
                slug: workspace.slug,
                host: workspace.host(),
                logoUrl: workspace.logoUrl(),
                url: context.url('/'),
            },
            changed,
            note: changed.length === 0 ? 'Nothing needed changing.' : 'Workspace updated.',
            settingsUrl: context.url('/settings/general'),
        };
    }

    private async logo(url: string): Promise<UploadedFile> {
        const file = await new RemoteImage().fetch(url);

        const validator = Validator.make(
            { logo: file },
            { logo: ['required', 'image', 'mimes:png,jpg,jpeg,webp,gif', 'max:5120', 'dimensions:max_width=8000,max_height=8000'] },
        );
        if (await validator.fails()) {
            throw new ToolError('That image can’t be used: ' + validator.errors().all().join(' '));
        }

        return file;
    }
}
