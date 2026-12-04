/**
 * App\Support\Monitors\MonitorService: the service behind a monitor, when the panel can
 * tell: an app on the monitor's machine whose domain (from its last deploy) is the
 * monitor's host, then a service listening on a TCP monitor's port, then one named like
 * the host's first label (shop.example.com and the app shop).
 */
import { ltrim, trim } from '@/server/laravel/php';
import type { Machine } from '@/server/models/Machine';
import type { Monitor } from '@/server/models/Monitor';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { SiteTraffic } from '@/server/support/Traffic/SiteTraffic';
import { asList, asRecord, parseUrl, truthy } from '../Integrations/php';

export interface MonitorServiceInfo {
    machine: number;
    machineName: string;
    key: string;
    name: string;
    managed: boolean;
}

export class MonitorService {
    static async of(monitor: Monitor): Promise<MonitorServiceInfo | null> {
        const machine = monitor.machine_id === null ? null : await monitor.related<Machine | null>('machine');
        if (machine === null) return null;
        const host = trim(String((monitor.type === 'tcp' ? monitor.host : parseUrl(String(monitor.url ?? ''))?.host) ?? ''), '.').toLowerCase();
        const services = (await AppReleases.visible(machine)).filter((s) => typeof s.key === 'string');
        let found: Record<string, unknown> | null = null;

        if (host !== '') {
            outer: for (const app of Object.keys(await AppReleases.live(machine))) {
                for (const domain of await SiteTraffic.domains(machine, app)) {
                    if (MonitorService.covers(domain.toLowerCase(), host)) {
                        const service = await AppReleases.find(machine, app);
                        if (service !== null && typeof service.key === 'string') {
                            found = service;
                            break outer;
                        }
                    }
                }
            }
        }
        if (found === null && monitor.type === 'tcp' && monitor.port !== null) {
            found = services.find((s) => asList(s.ports ?? []).map((p) => Math.trunc(Number(p)) || 0).includes(monitor.port as number)) ?? null;
        }
        const label = host.split('.')[0];
        if (found === null && label !== '') {
            found =
                services.find((s) => {
                    const app = s.app ?? AppReleases.parse(typeof s.name === 'string' ? s.name : null)?.app ?? ltrim(String(s.name ?? ''), '/');
                    return String(app).toLowerCase() === label;
                }) ?? null;
        }
        if (found === null) return null;

        const name = ServiceLabels.display(machine, found);
        return {
            machine: machine.id,
            machineName: machine.name,
            key: String(found.key),
            name: truthy(name) ? name : String(found.key),
            managed: asRecord(found.details).managed === 'true',
        };
    }

    private static covers(domain: string, host: string): boolean {
        return domain === host || (domain.startsWith('*.') && host.endsWith(domain.slice(1)) && host.split('.').length === domain.split('.').length);
    }
}
