/** App\Mcp\Tools\Import\GetImport (get_import): an import from Dokploy or Coolify, or the workspace's recent ones. */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { Import } from '@/server/models/Import';
import { Imports } from '@/server/support/Imports/Imports';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';

export class GetImport extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Import\\GetImport';

    name(): string {
        return 'get_import';
    }

    title(): string {
        return 'Get an import';
    }

    description(): string {
        return 'Shows an import from Dokploy or Coolify: whether it’s still reading, why it failed (on a read one, error is why reading it again didn’t work, and the services are what it read before; with errorField move, it’s why the last move stopped before it was through), or, once read, each service it read with what it becomes in ServerOS (target is the app name) and its state: ready, input (it needs something first, said in its notes, like connecting GitHub or joining a server) or skip (it can’t be imported yet). import.moving is true while a move is queued or running, before or between its services’ deploys. Leave out import for the workspace’s recent imports. Env values and passwords are never shown.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object({ import: Schema.integer('The import’s id, as import_from_dokploy returned it.', 1) });
    }

    override permission(): WorkspacePermission {
        return WorkspacePermission.ManageSettings;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { import: ['sometimes', 'nullable', 'integer', 'min:1'] });
        if (data.import === null || data.import === undefined) {
            return { imports: await Imports.recent(context.workspace) };
        }
        const record = await Import.query().where('workspace_id', context.workspace.id).whereKey(data.import).first();
        if (record === null) {
            throw new ToolError(`No import #${String(data.import)} in this workspace. Leave out import to list recent ones.`);
        }

        return {
            import: await Imports.present(record),
            preview: await Imports.preview(record),
            moves: await Imports.moves(record),
            url: context.url(`/imports/${record.id}`),
        };
    }
}
