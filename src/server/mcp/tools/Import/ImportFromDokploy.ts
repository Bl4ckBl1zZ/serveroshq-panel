/** App\Mcp\Tools\Import\ImportFromDokploy (import_from_dokploy): reads a Dokploy install through its API. */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { Import } from '@/server/models/Import';
import { DokployApi } from '@/server/support/Imports/Dokploy/DokployApi';
import { Imports } from '@/server/support/Imports/Imports';
import { Platform } from '@/server/support/Imports/Platform';
import { filled } from '@/server/support/Integrations/php';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';

export class ImportFromDokploy extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Import\\ImportFromDokploy';

    name(): string {
        return 'import_from_dokploy';
    }

    title(): string {
        return 'Import from Dokploy';
    }

    description(): string {
        return 'Reads a Dokploy install through its API, as Import from Dokploy on the Projects page does: every project, environment and service, with their domains, env and mounts. It only reads: nothing in Dokploy or on any machine changes, and nothing moves yet. Needs Dokploy’s address and an API key an owner or admin made in Dokploy (Settings, Profile, API keys); the key isn’t kept once it’s read. To read an import again after changing something in Dokploy, give its id as import with a key: what it read stays until the new read is in. Reading runs in the background: follow it with get_import, which shows what each service would become in ServerOS and what it needs first.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                url: Schema.string('The address Dokploy opens at, like https://dokploy.example.com. Not needed with import.', null, 500),
                api_key: Schema.string('A Dokploy API key.', null, 500),
                machine: Schema.machine('The machine the services would move to: its id or name. Leave it out to choose later.'),
                import: Schema.integer('An import read from Dokploy’s address before, to read again from the same address. Not with url or machine.', 1),
            },
            ['api_key'],
        );
    }

    /** It calls the Dokploy address it's given. */
    override openWorld(): boolean {
        return true;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override permission(): WorkspacePermission {
        return WorkspacePermission.ManageSettings;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, {
            url: ['required_without:import', 'nullable', 'string', 'max:500'],
            api_key: ['required', 'string', 'max:500'],
            machine: ['sometimes', 'nullable'],
            import: ['sometimes', 'integer', 'min:1', 'prohibits:url,machine'],
        });
        if (data.import !== null && data.import !== undefined) {
            return this.readAgain(context, Math.trunc(Number(data.import)), String(data.api_key).trim());
        }
        const url = DokployApi.normalise(String(data.url ?? ''));
        if (url === null) {
            throw new ToolError('That isn’t an address ServerOS can read. Give the one Dokploy opens at, like https://dokploy.example.com.');
        }
        if ([...url].length > 255) {
            throw new ToolError('That address is too long. Give the one Dokploy opens at, like https://dokploy.example.com.');
        }
        const machine = filled(data.machine ?? null) ? await context.machine(data.machine) : null;

        if (await Imports.reading(context.workspace)) {
            throw new ToolError('An import is still being read. Wait for it to finish (get_import), then start another.');
        }
        const record = await Imports.start(context.workspace, context.user, machine, 'api', url, { url, key: String(data.api_key).trim() });
        await context.record('import.create', record.label, null, { platform: 'dokploy', source: 'api' });

        return {
            import: await Imports.present(record),
            url: context.url(`/imports/${record.id}`),
            note: 'Reading runs in the background, usually for a few seconds. Call get_import with this id for what would move.',
        };
    }

    private async readAgain(context: McpContext, id: number, key: string): Promise<Record<string, unknown>> {
        let record = await Import.query().where('workspace_id', context.workspace.id).whereKey(id).first();
        if (record === null) {
            throw new ToolError(`No import #${id} in this workspace. get_import lists recent ones.`);
        }
        if (record.source !== 'api') {
            throw new ToolError('That import was read from an export file, so it reads again from a new export, on the import page.');
        }
        if (record.platform !== Platform.DOKPLOY) {
            throw new ToolError(`That import is from ${Platform.name(record.platform)}, so it reads again on the import page.`);
        }
        if (record.status === Import.READING || (await Imports.reading(context.workspace))) {
            throw new ToolError('An import is still being read. Wait for it to finish (get_import), then read it again.');
        }
        const url = DokployApi.normalise(record.label);
        if (url === null) {
            throw new ToolError('ServerOS can’t read that address again. Import it again with import_from_dokploy and its address.');
        }
        record = await Imports.readAgain(record, { url, key });
        await context.record('import.read', record.label, null, { source: 'api' });

        return {
            import: await Imports.present(record),
            url: context.url(`/imports/${record.id}`),
            note: 'Reading runs in the background. What it read before stays until the new read is in; if the new read fails, import.error says why. Call get_import with this id.',
        };
    }
}
