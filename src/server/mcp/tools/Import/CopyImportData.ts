/** App\Mcp\Tools\Import\CopyImportData (copy_import_data): copies a moved import's database data, as Copy data on the import page does. */
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { Import } from '@/server/models/Import';
import type { Machine } from '@/server/models/Machine';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { DokployData } from '@/server/support/Imports/Dokploy/DokployData';
import { Imports } from '@/server/support/Imports/Imports';
import type { McpContext } from '../../McpContext';
import { Schema, type JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool } from '../../Tool';
import { ToolError } from '../../ToolError';
import { ServerWork } from '../Machine/ServerWork';

export class CopyImportData extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Import\\CopyImportData';

    override enabled(): boolean {
        return DokployData.enabled();
    }

    name(): string {
        return 'copy_import_data';
    }

    title(): string {
        return 'Copy an import’s database data';
    }

    description(): string {
        return 'Copies the data of every database move_import moved (PostgreSQL, MySQL, MariaDB and MongoDB) from Dokploy’s copy into ServerOS’s, as Copy data on the import page does. It replaces everything the ServerOS copy holds: anything written to it since is lost. A database is skipped when an app that uses it (one in its project, or one in another project whose env names it, which move_import pointed at it) has a domain on ServerOS, since its ServerOS copy may be live. ServerOS adopts Dokploy’s database container for the copy, which changes nothing about it, and lets go of it after. The dump streams into the ServerOS container, which has to answer as that container before anything in it is emptied, and every table’s rows in the dump are checked against the ServerOS copy: the counts are the dump’s, from when it was taken, never Dokploy’s live database, which keeps taking writes. MySQL and MariaDB dump only InnoDB tables at a single moment, and MongoDB dumps each collection at its own. A failed PostgreSQL copy rolls back and changes nothing; a failed MySQL, MariaDB or MongoDB copy may leave the ServerOS copy empty or partial. Only the database Dokploy names is copied; the note names any other databases on the same server. Dokploy keeps serving and taking writes, so copy again right before switching domains. Redis is a cache and starts empty. Can’t be undone: ask the person first, then pass confirm set to the name of the machine the import moved to, exactly. It runs in the background: each database’s data state (adopting, copying, copied with its row check, failed or skipped and why) is in get_import’s moves.';
    }

    override inputSchema(): JsonSchema {
        return Schema.object(
            {
                import: Schema.integer('The import’s id, as import_from_dokploy returned it.', 1),
                confirm: Schema.confirm('the name of the machine the import moved to'),
            },
            ['import', 'confirm'],
        );
    }

    override destructive(): boolean {
        // It replaces what the ServerOS databases hold.
        return true;
    }

    override scope(): string {
        // It runs a script in Dokploy's database containers.
        return Scopes.COMMANDS;
    }

    override permission(): WorkspacePermission {
        return WorkspacePermission.ManageSettings;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
        const data = await this.validate(args, { import: ['required', 'integer', 'min:1'], confirm: ['nullable', 'string', 'max:200'] });
        const record = await Import.query().where('workspace_id', context.workspace.id).whereKey(data.import).first();
        if (record === null) {
            throw new ToolError(`No import #${String(data.import)} in this workspace. get_import lists recent ones.`);
        }
        if (!(await record.items().where('state', 'done').whereNotNull('service').exists())) {
            throw new ToolError('Nothing has moved yet: move_import first, then copy the data once its databases are done.');
        }
        // It runs a script in database containers on the machine, which takes what managing machines does.
        await context.require(WorkspacePermission.ManageMachines);
        const machine = await record.related<Machine | null>('machine');
        if (machine === null) {
            throw new ToolError('That import has nothing moved to copy into.');
        }
        ServerWork.confirm(data, machine.name, 'machine', `It replaces everything ServerOS’s copy of each moved database on ${machine.name} holds.`);

        let started: number;
        try {
            started = await DokployData.make().start(record, context.user);
        } catch (e) {
            if (e instanceof RuntimeException) throw new ToolError(e.message);
            throw e;
        }
        if (started > 0) {
            await context.record('import.copy', record.label, machine, { databases: started });
        }

        return {
            import: await Imports.present(record),
            started,
            moves: await Imports.moves(await record.refresh()),
            url: context.url(`/imports/${record.id}`),
            note:
                started > 0
                    ? 'Copying runs in the background. Follow each database’s data with get_import.'
                    : 'No copy started: each database’s data in moves says why (skipped, already copying, or failed).',
        };
    }
}
