/** App\Mcp\Tools\Machine\RemoveMachine (app/Mcp/Tools/Machine/RemoveMachine.php). */
import { BackupDestination } from '@/server/models/BackupDestination';
import type { Machine } from '@/server/models/Machine';
import { MachineMoves } from '@/server/support/Machines/MachineMoves';
import { ServerWork } from './ServerWork';
import type { McpContext } from '../../McpContext';
import type { JsonSchema } from '../../Schema';
import { Scopes } from '../../Scopes';
import { Tool, type ToolResult } from '../../Tool';
import { ToolError } from '../../ToolError';

export class RemoveMachine extends Tool {
    static override phpClass = 'App\\Mcp\\Tools\\Machine\\RemoveMachine';

    name(): string {
        return "remove_machine";
    }

    title(): string {
        return "Remove a machine";
    }

    description(): string {
        return "Removes a machine from ServerOS, with its deploy and job history, service groups, status page, backup records and logs. If it receives other machines’ backups (an SFTP backup destination), that destination goes too and those machines stop backing up until given another. Its monitors stay, no longer tied to it. Nothing on the machine is touched: its services keep running, but ServerOS stops watching, alerting on and backing it up, and the daemon there is no longer accepted (to bring the machine back, connect it again with add_machine; to clean up the machine, run “serverosd disconnect” on it). Can’t be undone: ask the person first, then pass confirm set to the machine’s name exactly. With confirm empty (\"\") it changes nothing and says what would go with it, to tell the person.";
    }

    override inputSchema(): JsonSchema {
        return {"type": "object", "properties": {"machine": {"type": "string", "description": "The machine: its id or its name (as list_machines shows).", "maxLength": 120}, "confirm": {"type": "string", "description": "Type the machine’s name exactly, to confirm. Ask the person first: this can’t be undone.", "maxLength": 200}}, "additionalProperties": false, "required": ["machine", "confirm"]} as JsonSchema;
    }

    override scope(): string {
        return Scopes.WRITE;
    }

    override destructive(): boolean {
        return true;
    }

    async handle(context: McpContext, args: Record<string, unknown>): Promise<ToolResult> {
        const data = await this.validate(args, { machine: ['required', ServerWork.reference()], confirm: ['nullable', 'string', 'max:200'] });
        const machine = await context.machine(data.machine);
        const moving = await MachineMoves.blocksRemoval(machine);
        if (moving !== null) throw new ToolError(`${moving} Nothing was changed.`);

        const destinations = await BackupDestination.query().where('workspace_id', context.workspace.id).where('machine_id', machine.id).get();
        const senders: Machine[] =
            destinations.length === 0
                ? []
                : await context.workspace
                      .machines()
                      .whereIn(
                          'backup_destination_id',
                          destinations.map((d) => d.id),
                      )
                      .whereKeyNot(machine.id)
                      .orderBy('name')
                      .get();
        const warning =
            'This can’t be undone.' +
            (destinations.length === 0
                ? ''
                : ' It also removes the backup destination ' +
                  destinations.map((d) => `“${d.name}”`).join(', ') +
                  ' it receives backups for' +
                  (senders.length === 0 ? '.' : ', so ' + senders.map((m) => m.name).join(', ') + ' will stop backing up until given another.'));
        ServerWork.confirm(data, machine.name, 'machine', warning);

        const name = machine.name;
        const id = machine.id;
        await context.record('machine.remove', name);
        await machine.delete();

        return {
            removed: { id, name },
            backupDestinationsRemoved: destinations.map((d) => ({ id: d.id, name: d.name })),
            machinesWithoutBackupDestination: senders.map((m) => ({ id: m.id, name: m.name })),
            note: `Removed ${name}. Nothing on the machine was changed.`,
        };
    }
}
