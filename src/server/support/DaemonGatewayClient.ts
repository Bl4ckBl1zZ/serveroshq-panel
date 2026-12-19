/**
 * App\Support\DaemonGatewayClient: how the panel talks to a machine's daemon, through
 * serveros-gateway's internal HTTP API (config('daemon.gateway_internal_url')).
 *
 *   const gateway = new DaemonGatewayClient();
 *   await gateway.control(machine, { type: 'reconfigure', mode: 'managed' });
 *   await gateway.dispatch(machine, job.id, { actor, confirmed: true, timeout_secs, job: { type: 'deploy', ... } });
 *
 * Every call: `X-Gateway-Secret`, `Accept: application/json`, JSON body, 5 s timeout.
 * control(): POST {base}/machines/{uid}/control `{control}`; 404 means the daemon is offline.
 * dispatch(): needs config('daemon.commands_enabled'); first switches the daemon to managed
 * mode (POST .../control `{control: {type: 'reconfigure', mode: 'managed'}}`), then
 * POST .../commands `{id, command}`, which must answer 202.
 * Failures are RuntimeException with the PHP messages; a ConnectionException becomes
 * "The daemon gateway is unreachable." with the original as `cause`.
 */
import { ConnectionException, Http } from '@/server/httpClient';
import { config } from '@/server/laravel/config';
import type { MachineAttributes } from '@/server/models/Machine';
import { RuntimeException } from './daemon/RuntimeException';

export { RuntimeException };

export class DispatchUnconfirmed extends RuntimeException {}

/** What the client reads from a machine (a Machine model, or anything with its uid). */
export type GatewayMachine = Pick<MachineAttributes, 'uid'>;

function rtrimSlash(value: string): string {
    return value.replace(/\/+$/, '');
}

export class DaemonGatewayClient {
    async control(machine: GatewayMachine, control: Record<string, unknown>): Promise<void> {
        const base = config<unknown>('daemon.gateway_internal_url');
        const secret = config<unknown>('daemon.gateway_secret');
        if (typeof base !== 'string' || base === '' || typeof secret !== 'string' || secret === '' || machine.uid === null || machine.uid === undefined) {
            throw new RuntimeException('Daemon controls are not configured on this panel.');
        }

        let response;
        try {
            response = await Http.timeout(5).acceptJson().withHeaders({ 'X-Gateway-Secret': secret })
                .post(rtrimSlash(base) + '/machines/' + machine.uid + '/control', { control });
        } catch (e) {
            if (e instanceof ConnectionException) throw new RuntimeException('The daemon gateway is unreachable.', { cause: e });
            throw e;
        }
        if (!response.successful()) {
            throw new RuntimeException(response.status() === 404 ? 'The daemon is offline.' : 'The gateway turned it down (' + response.status() + ').');
        }
    }

    async dispatch(machine: GatewayMachine, id: string, command: Record<string, unknown>): Promise<void> {
        const base = config<unknown>('daemon.gateway_internal_url');
        const secret = config<unknown>('daemon.gateway_secret');
        if (!config('daemon.commands_enabled') || typeof base !== 'string' || base === '' || typeof secret !== 'string' || secret === '') {
            throw new RuntimeException('Daemon commands are not configured on this panel.');
        }
        if (machine.uid === null || machine.uid === undefined) {
            throw new RuntimeException('This machine has no connected daemon.');
        }

        try {
            const client = () => Http.timeout(5).withoutRedirecting().acceptJson().withHeaders({ 'X-Gateway-Secret': secret });
            const url = rtrimSlash(base) + '/machines/' + machine.uid;
            const mode = await client().post(url + '/control', {
                control: { type: 'reconfigure', mode: 'managed' },
            });
            if (!mode.successful()) {
                throw new RuntimeException(mode.status() === 404 ? 'The daemon is offline. Reconnect it before deploying.' : 'The gateway could not enable daemon commands.');
            }

            let response;
            try {
                response = await client().post(url + '/commands', { id, command });
            } catch (e) {
                // Only DNS, connect and TLS failures in httpClient/transport prove the gateway never saw the job.
                if (!(e instanceof ConnectionException) || /^(?:cURL error (?:(?:5|6|7|35|60):|28: Connection timed out)|Connection refused)/.test(e.message)) throw e;
                throw new DispatchUnconfirmed('The gateway didn’t answer, so it isn’t known yet whether the machine got the job.', { cause: e });
            }
            if (response.status() !== 202) {
                throw new RuntimeException(response.status() === 404 ? 'The daemon disconnected before the job could be queued.' : 'The gateway could not queue the deploy job.');
            }
        } catch (e) {
            if (e instanceof ConnectionException) throw new RuntimeException('The daemon gateway is unreachable.', { cause: e });
            throw e;
        }
    }
}
