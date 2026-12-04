/**
 * App\Http\Controllers\SearchController: the search box. Up to five each of machines,
 * services, monitors and workflows whose name (or address) has the words.
 *
 *   __invoke  GET {workspace}/search?q=  workspace.search
 */
import type { Machine } from '@/server/models/Machine';
import type { Monitor } from '@/server/models/Monitor';
import type { Workflow } from '@/server/models/Workflow';
import type { Workspace } from '@/server/models/Workspace';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { StatusReport } from '@/server/support/StatusPages/StatusReport';
import { json } from '../responses';
import type { Handler } from '../types';

export const EACH = 5;

export const __invoke: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const data = await req.validate({ q: ['required', 'string', 'max:100'] });
    const q = String(data.q).replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '').toLowerCase();
    // addcslashes($q, '%_\\'): LIKE wildcards are searched for as themselves.
    const like = `%${q.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    const machines: Machine[] = await workspace.machines().orderBy('name').select('id', 'name', 'ip_address', 'inventory', 'service_labels').get();

    const services: { label: string; hint: string; url: string }[] = [];
    outer: for (const machine of machines) {
        for (const service of await AppReleases.visible(machine)) {
            const name = String(service.name ?? '');
            const label = typeof service.label === 'string' ? service.label : StatusReport.friendlyName(typeof service.app === 'string' ? service.app : name);
            if (name !== '' && (name.toLowerCase().includes(q) || label.toLowerCase().includes(q))) {
                services.push({
                    label,
                    hint: `${name} · ${machine.name}`,
                    url: workspace.url(`/machines/${machine.id}/services/${service.app !== undefined ? `app:${String(service.app)}` : String(service.key)}`),
                });
            }
            if (services.length >= EACH) break outer;
        }
    }

    const monitors: Monitor[] = await workspace
        .monitors()
        .where((w) => w.whereLike('name', like).orWhereLike('url', like).orWhereLike('host', like))
        .orderBy('name')
        .limit(EACH)
        .get();
    const workflows: Workflow[] = await workspace.workflows().whereLike('name', like).orderBy('name').limit(EACH).select('id', 'name', 'enabled').get();

    return json({
        machines: machines
            .filter((m) => m.name.toLowerCase().includes(q) || String(m.ip_address ?? '').includes(q))
            .slice(0, EACH)
            .map((m) => ({ label: m.name, hint: m.ip_address, url: workspace.url(`/machines/${m.id}`) })),
        services,
        monitors: monitors.map((m) => ({ label: m.name, hint: m.target(), url: workspace.url(`/monitors/${m.id}`) })),
        workflows: workflows.map((w) => ({ label: w.name, hint: w.enabled ? 'On' : 'Off', url: workspace.url(`/workflows/${w.id}`) })),
    });
};
