/**
 * App\Jobs\ResendMachineSettings (ShouldQueue, one try): a machine has another daemon now (a
 * move of a whole machine swapped the hardware its row describes): the machine's policy and
 * the logs it keeps to itself are sent to it. The copy brings the source's daemon.toml, so
 * the new machine's daemon mostly has them already; this covers the old machine, which now
 * follows the "(old)" row's settings, and anything changed after the last copy. Traffic
 * settings aren't sent: they come with the copy (the daemon's state and the web server's own
 * config). A policy that can't reach it yet is sent when it next says hello.
 *
 *   await ResendMachineSettings.dispatch(machine.id).delay(now().addSeconds(5));
 */
import { app } from '@/server/laravel/container';
import { Machine } from '@/server/models/Machine';
import { Job } from '@/server/queue/Job';
import { DaemonGatewayClient } from '@/server/support/DaemonGatewayClient';
import { DaemonJobQueue } from '@/server/support/DaemonJobQueue';
import { LogSkipRules } from '@/server/support/Logs/LogSkipRules';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';

export class ResendMachineSettings extends Job {
    static override phpClass = 'App\\Jobs\\ResendMachineSettings';

    override tries: number | null = 1;

    constructor(public machineId: number) {
        super();
    }

    override async handle(): Promise<void> {
        const machine = await Machine.query().find(this.machineId);
        if (machine === null) return;
        await MachinePolicies.sync(machine);

        const rules = machine.log_skip;
        if (rules !== null && !LogSkipRules.isEmpty(rules) && DaemonJobQueue.canSkipLogs(machine)) {
            try {
                const gateway = app.make<DaemonGatewayClient>('App\\Support\\DaemonGatewayClient', () => new DaemonGatewayClient());
                await gateway.control(machine, { type: 'reconfigure', log_skip: rules });
            } catch (e) {
                // Offline: the rules stay on the machine's page, to save again once it's back.
                if (!(e instanceof RuntimeException)) throw e;
            }
        }
    }
}
