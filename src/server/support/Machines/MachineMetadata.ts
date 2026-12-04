/**
 * App\Support\Machines\MachineMetadata (app/Support/Machines/MachineMetadata.php): a
 * machine's provider, region and tier, which people can set and policies match on.
 *
 *   await MachineMetadata.matches(machine, 'region', 'fsn1');   // any case
 *   await MachineMetadata.matches(machine, 'tag', '12');        // carries tag 12
 *   MachineMetadata.apply(machine, { tier: 'gold' });           // ['tier']
 */
import type { Machine } from '@/server/models/Machine';
import type { Workspace } from '@/server/models/Workspace';
import { DaemonFacts } from '@/server/support/DaemonFacts';

type Field = 'provider' | 'region' | 'tier';

function cut(text: string, max: number): string {
    return Array.from(text).slice(0, max).join('');
}

/** strnatcasecmp, for sort(SORT_NATURAL | SORT_FLAG_CASE). */
function natural(a: string, b: string): number {
    return a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });
}

export const MachineMetadata = {
    BUILT_IN: ['provider', 'region', 'tier'] as readonly string[],
    MAX_VALUE: 100,

    value(machine: Machine, field: string): string | null {
        const value = field === 'provider' ? machine.provider : field === 'region' ? machine.region : field === 'tier' ? machine.tier : null;
        return typeof value === 'string' && value !== '' ? value : null;
    },

    /** provider, region and tier match by value (any case); tag matches a machine carrying that tag (by id). */
    validField(field: string): boolean {
        return [...MachineMetadata.BUILT_IN, 'tag'].includes(field);
    },

    async matches(machine: Machine, field: string, value: string): Promise<boolean> {
        if (field === 'tag') {
            return /^\d+$/.test(value.trim()) && (await machine.hasTag(Number.parseInt(value, 10)));
        }
        const mine = MachineMetadata.value(machine, field);
        return mine !== null && mine.toLowerCase() === value.trim().toLowerCase();
    },

    apply(machine: Machine, changes: Partial<Record<Field, string | null>>): string[] {
        const before = { provider: machine.provider, region: machine.region, tier: machine.tier };

        if ('provider' in changes) {
            const provider = String(changes.provider ?? '').trim();
            machine.forceFill(
                provider === ''
                    ? { provider_manual: false, provider: DaemonFacts.provider((machine.facts ?? {}) as Record<string, unknown>) ?? 'Other' }
                    : { provider_manual: true, provider: cut(provider, 60) },
            );
        }
        if ('region' in changes) {
            const region = String(changes.region ?? '').trim();
            machine.forceFill(region === '' ? { region_manual: false, region: MachineMetadata.detectedRegion(machine) } : { region_manual: true, region: cut(region, 60) });
        }
        if ('tier' in changes) {
            const tier = String(changes.tier ?? '').trim();
            machine.forceFill({ tier: tier === '' ? null : cut(tier, 60) });
        }

        const after = { provider: machine.provider, region: machine.region, tier: machine.tier };
        return (Object.keys(after) as Field[]).filter((field) => after[field] !== before[field]);
    },

    detectedRegion(machine: Machine, facts: Record<string, unknown> | null = null): string | null {
        const hosting = ((facts ?? machine.facts ?? {}) as Record<string, unknown>).hosting;
        const region = hosting !== null && typeof hosting === 'object' ? (hosting as Record<string, unknown>).region : null;
        return typeof region === 'string' && region !== '' ? cut(region, 60) : null;
    },

    fromFacts(machine: Machine, facts: Record<string, unknown>, provider: string | null): Record<string, string | null> {
        const changes: Record<string, string | null> = {};
        if (!machine.provider_manual) changes.provider = provider ?? machine.provider;
        const region = machine.region_manual ? null : MachineMetadata.detectedRegion(machine, facts);
        if (region !== null) changes.region = region;
        return changes;
    },

    async inUse(workspace: Workspace): Promise<{ providers: string[]; regions: string[]; tiers: string[] }> {
        const machines = await workspace.machines().get();
        const distinct = (field: Field) =>
            [...new Set(machines.map((m) => m[field]).filter((v): v is string => typeof v === 'string' && v !== ''))].sort(natural);

        return { providers: distinct('provider'), regions: distinct('region'), tiers: distinct('tier') };
    },
};
