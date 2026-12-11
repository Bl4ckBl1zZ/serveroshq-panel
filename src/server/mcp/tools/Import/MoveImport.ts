/** App\Mcp\Tools\Import\MoveImport (move_import): moves an import's ready services onto its machine, as Move on the import page does. */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { MoveImport as MoveImportJob } from '@/server/jobs/MoveImport';
import { Import } from '@/server/models/Import';
import { ImportItem } from '@/server/models/ImportItem';
import type { Machine } from '@/server/models/Machine';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DokployData } from '@/server/support/Imports/Dokploy/DokployData';
import { DokployMove } from '@/server/support/Imports/Dokploy/DokployMove';
import { DokployPreview } from '@/server/support/Imports/Dokploy/DokployPreview';
import { Imports } from '@/server/support/Imports/Imports';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';

export class MoveImport extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Import\\MoveImport';

    name(): string {
        return 'move_import';
    }

    title(): string {
        return 'Move an import’s services';
    }

    description(): string {
        return (
            'Moves an import from Dokploy onto its machine, as Move on the import page does: makes its projects, environments and tags, and deploys every service get_import calls ready as a ServerOS app next to Dokploy, with its env but without its domains, so Dokploy keeps serving. Databases are made empty, with Dokploy’s credentials, and apps are pointed at them; ' +
            (DokployData.enabled() ? 'copy_import_data copies their data once they’ve moved.' : 'their data moves in a later step.') +
            ' Services that need something or can’t be imported are left, and so are Compose apps unless this connection may run commands, on this run and every run it queues. It runs in the background: follow each service’s state (deploying, done, failed and why) in get_import’s moves. Running it again tries only what failed or wasn’t ready. The import must be read and have a machine.'
        );
    }

    override inputSchema(): JsonSchema {
        return Schema.object({ import: Schema.integer('The import’s id, as import_from_dokploy returned it.', 1) }, ['import']);
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override permission(): WorkspacePermission {
        return WorkspacePermission.ManageSettings;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { import: ['required', 'integer', 'min:1'] });
        const record = await Import.query().where('workspace_id', context.workspace.id).whereKey(data.import).first();
        if (record === null) {
            throw new ToolError(`No import #${String(data.import)} in this workspace. get_import lists recent ones.`);
        }
        if (record.status !== Import.READY) {
            throw new ToolError(`That import isn’t read yet (${record.status}). Follow it with get_import.`);
        }
        if (Imports.cleared(record)) {
            throw new ToolError(`${Imports.clearedMessage()} Read it again with import_from_dokploy and this import’s id (one read through the API), or on the import page.`);
        }
        const machine = await record.related<Machine | null>('machine');
        if (machine === null) {
            throw new ToolError('Choose the machine to move it to first, on the import page.');
        }
        // It deploys onto a machine, which takes what deploying does.
        await context.require(WorkspacePermission.ManageMachines);
        try {
            DokployMove.assertOwnMachine(record, machine);
        } catch (e) {
            if (e instanceof RuntimeException) throw new ToolError(e.message);
            throw e;
        }
        // A Compose file can control the machine in ways a check of its text can't rule out, so moving one takes what
        // running commands does. On the import page it's the person's own file going onto their own machine.
        const moves = await Imports.moves(record);
        const compose = ((await Imports.preview(record))?.rows ?? []).some(
            (row) =>
                row.kind === 'compose' &&
                row.state === DokployPreview.READY &&
                !([ImportItem.DEPLOYING, ImportItem.DONE] as (string | undefined)[]).includes(moves[row.key]?.state),
        );
        if (compose && !context.allows(Scopes.COMMANDS)) {
            throw new ToolError(
                context.via === 'assistant'
                    ? 'This import has a Compose app, and its Compose file can control Docker on the machine (root access), so Ask AI doesn’t move it. Tell the person to move it from the import page.'
                    : 'This import has a Compose app, and its Compose file can control Docker on the machine (root access), so moving it needs a connection allowed to run commands. Reconnect and allow “Run commands” (it needs two-factor authentication), or move it from the import page.',
            );
        }

        // Kept for every run after this one, so a Compose app that only turns ready later still needs the scope.
        if (!(await MoveImportJob.start(record, context.user, context.allows(Scopes.COMMANDS)))) {
            throw new ToolError('It’s already moving. Follow it with get_import, and move it again once that’s done.');
        }
        await context.record('import.move', record.label, machine);

        return {
            import: await Imports.present(record),
            moves: await Imports.moves(await record.refresh()),
            url: context.url(`/imports/${record.id}`),
            note: 'Moving runs in the background. Follow each service with get_import.',
        };
    }
}
