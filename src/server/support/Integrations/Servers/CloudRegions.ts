/**
 * App\Support\Integrations\Servers\CloudRegions (app/Support/Integrations/Servers/CloudRegions.php):
 * the regions a ChoosesRegions account lists servers in, for its page and the regions form.
 *
 *   await CloudRegions.linkedIn(integration, ['fra1']) // { fra1: ['web-1'] }
 */
import type { Integration } from '@/server/models/Integration';
import type { IntegrationServer } from '@/server/models/IntegrationServer';
import type { Machine } from '@/server/models/Machine';
import { IntegrationFailed } from '../IntegrationFailed';
import type { ChoosesRegions } from './ChoosesRegions';
import { ServerLocation } from './ServerLocation';

const machineOf = (row: IntegrationServer): Machine | null => (row.getRelation('machine') as Machine | null | undefined) ?? null;
const regionOf = (row: IntegrationServer): string => String(((row.details ?? {}) as Record<string, unknown>).location ?? '');

export interface RegionRow {
    name: string;
    city: string;
    country: string;
    zone: string | null;
    chosen: boolean;
    default: boolean;
    servers: number;
    linked: string[];
}

export class CloudRegions {
    static async props(integration: Integration, provider: ChoosesRegions): Promise<{ list: RegionRow[]; error: string | null }> {
        const chosen = provider.chosenRegions(integration);
        const fallback = provider.defaultRegion(integration);
        let error: string | null = null;
        let all: ServerLocation[];
        try {
            all = await provider.regions(integration);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            error = e.message;
            all = chosen.map((name) => new ServerLocation(name, name, ''));
        }

        const found: Record<string, { servers: number; linked: string[] }> = {};
        for (const row of await integration.servers().with('machine').get()) {
            const region = regionOf(row);
            found[region] ??= { servers: 0, linked: [] };
            found[region].servers++;
            const machine = machineOf(row);
            if (machine !== null) found[region].linked.push(machine.name);
        }

        return {
            list: all.map((region) => ({
                ...region.toArray(),
                chosen: chosen.includes(region.name),
                default: region.name === fallback,
                servers: found[region.name]?.servers ?? 0,
                linked: found[region.name]?.linked ?? [],
            })),
            error,
        };
    }

    /** Machines linked to servers in the given regions, by region. */
    static async linkedIn(integration: Integration, regions: string[]): Promise<Record<string, string[]>> {
        const out: Record<string, string[]> = {};
        for (const row of await integration.servers().whereNotNull('machine_id').with('machine').get()) {
            const region = regionOf(row);
            const machine = machineOf(row);
            if (regions.includes(region) && machine !== null) {
                (out[region] ??= []).push(machine.name);
            }
        }

        return out;
    }
}
