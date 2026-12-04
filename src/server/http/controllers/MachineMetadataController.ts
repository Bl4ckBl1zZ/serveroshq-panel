/**
 * App\Http\Controllers\MachineMetadataController (app/Http/Controllers/MachineMetadataController.php):
 * setting provider, region or tier on many machines at once.
 *
 *   bulk  POST {workspace}/machines/metadata  workspace.machines.metadata.bulk  #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { transaction } from '@/server/db';
import { Rule } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { MachineMetadata } from '@/server/support/Machines/MachineMetadata';
import { MachinePolicies } from '@/server/support/Machines/MachinePolicies';
import { back } from '../redirect';
import type { Handler } from '../types';

export const audit: ControllerAudit = { bulk: Audited };

const values = (v: unknown): unknown[] => (Array.isArray(v) ? v : v !== null && typeof v === 'object' ? Object.values(v) : []);

export const bulk: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({
        machines: ['required', 'array', 'min:1', 'max:500'],
        'machines.*': ['integer', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
        provider: ['sometimes', 'nullable', 'string', 'max:60'],
        region: ['sometimes', 'nullable', 'string', 'max:60'],
        tier: ['sometimes', 'nullable', 'string', 'max:60'],
    });

    const changes: Partial<Record<'provider' | 'region' | 'tier', string | null>> = {};
    for (const field of ['provider', 'region', 'tier'] as const) {
        if (Object.hasOwn(data, field)) changes[field] = data[field] === null || data[field] === undefined ? null : String(data[field]);
    }
    const ids = [...new Set(values(data.machines).map((id) => Math.trunc(Number(id))))];

    const changed = await MachinePolicies.whileChanging(workspace, ids, () =>
        transaction(async () => {
            let count = 0;
            const fields: string[] = [];
            for (const machine of await workspace.machines().whereIn('id', ids).get()) {
                const machineFields = MachineMetadata.apply(machine, changes);
                if (machineFields.length > 0) {
                    await machine.save();
                    count++;
                    fields.push(...machineFields);
                }
            }

            return { machines: count, fields: [...new Set(fields)] };
        }),
    );

    if (changed.machines === 0) {
        AuditContext.nothingChanged();
    } else {
        await Activity.record(workspace, 'machines.metadata', null, null, null, changed);
    }

    return back();
};
