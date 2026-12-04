/**
 * App\Mcp\Tools\Machine\PortChange (app/Mcp/Tools/Machine/PortChange.php): what open_port and
 * close_port share.
 */
import { changing, firewallJob } from '@/server/http/controllers/MachineFirewallController';
import type { Machine } from '@/server/models/Machine';
import { Firewall } from '@/server/support/Firewall';
import type { McpContext } from '../../McpContext';
import { Present } from '../../Present';
import { Schema, type JsonSchema } from '../../Schema';
import { ToolError } from '../../ToolError';
import { ServerWork } from './ServerWork';

const EXPOSURE: Record<string, string> = {
    open: 'now open to the internet',
    restricted: 'now reachable only from the addresses its rules allow',
    blocked: 'now blocked',
    docker: 'already reachable',
};

export const PortChange = {
    phpClass: 'App\\Mcp\\Tools\\Machine\\PortChange',

    schema(): Record<string, JsonSchema> {
        return {
            machine: Schema.machine(),
            port: Schema.integer('The port, 1–65535.', 1, 65535),
            proto: Schema.string('tcp (the default) or udp.', ['tcp', 'udp']),
            wait: ServerWork.waitSchema(),
        };
    },

    rules(): Record<string, unknown[]> {
        return {
            machine: ['required', ServerWork.reference()],
            port: ['required', 'integer', 'between:1,65535'],
            proto: ['nullable', 'in:tcp,udp'],
            confirm: ['nullable', 'string', 'max:200'],
            wait: ServerWork.waitRules(),
        };
    },

    async run(context: McpContext, work: ServerWork, machine: Machine, action: string, data: Record<string, unknown>): Promise<Record<string, unknown>> {
        const port = Math.trunc(Number(data.port));
        const proto = String(data.proto ?? 'tcp');

        const refused = action === 'close' ? Firewall.refuseClose(machine, port, proto) : Firewall.report(machine) === null ? Firewall.unavailable(null) : null;
        if (refused !== null) {
            throw new ToolError(refused + ' Nothing was changed.');
        }
        if (await changing(machine)) {
            throw new ToolError(`The firewall is already being changed on ${machine.name}. Try again in a moment. Nothing was changed.`);
        }
        await ServerWork.throttle(context, 'firewall', 20);

        let job = await work.queue(context, machine, 'firewall_rule', firewallJob(action, port, proto), 120);
        await context.record('machine.firewall', machine.name, machine, { action, port: `${port}/${proto}` });
        job = await context.waitForJob(job, Math.trunc(Number(data.wait ?? 0)));
        const result = (job.result ?? {}) as Record<string, unknown>;

        let note: string;
        if (job.state === 'succeeded') {
            note = `${port}/${proto} is ` + (EXPOSURE[String(result.exposure ?? '')] ?? 'changed') + ' (' + String(result.because ?? 'checked after the change') + ').';
        } else if (['failed', 'refused', 'timed_out', 'cancelled'].includes(job.state)) {
            note = 'It isn’t done: job.error says why, and get_firewall shows where it stands now.';
        } else {
            note = 'The machine is changing its firewall. get_firewall shows the result once the job has finished.';
        }

        return { machine: { id: machine.id, name: machine.name }, port: `${port}/${proto}`, job: await Present.job(job), note };
    },
};
