/** App\Support\StatusPages\StatusIncidents (app/Support/StatusPages/StatusIncidents.php): posting and updating status page incidents. */
import { transaction } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { Rule } from '@/server/laravel/validation';
import type { Machine } from '@/server/models/Machine';
import { StatusIncident } from '@/server/models/StatusIncident';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { StatusSubscriptions } from './StatusSubscriptions';

const phpTrim = (s: string) => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

export class StatusIncidents {
    static readonly phpClass = 'App\\Support\\StatusPages\\StatusIncidents';

    static openRules(workspace: Workspace): Record<string, unknown[]> {
        return {
            title: ['required', 'string', 'max:120'],
            impact: ['required', Rule.in([...StatusIncident.IMPACTS])],
            state: ['required', Rule.in(StatusIncident.STATES.filter((s) => s !== 'resolved'))],
            message: ['required', 'string', 'max:5000'],
            machine_id: ['nullable', 'integer', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
        };
    }

    static updateRules(): Record<string, unknown[]> {
        return {
            state: ['required', Rule.in([...StatusIncident.STATES])],
            message: ['required', 'string', 'max:5000'],
            impact: ['nullable', Rule.in([...StatusIncident.IMPACTS])],
        };
    }

    static async open(workspace: Workspace, machine: Machine | null, user: User | null, title: string, impact: string, state: string, message: string): Promise<StatusIncident> {
        const incident = await transaction(async () => {
            const created = (await workspace.statusIncidents().create({
                machine_id: machine?.id ?? null,
                title: phpTrim(title),
                impact,
                state,
                user_id: user?.id ?? null,
                started_at: now(),
            })) as StatusIncident;
            await created.updates().create({ state, message: phpTrim(message), user_id: user?.id ?? null });

            return created;
        });
        await StatusSubscriptions.incident(incident);

        return incident;
    }

    static async update(incident: StatusIncident, user: User | null, state: string, message: string, impact: string | null = null): Promise<StatusIncident> {
        const updated = await transaction(async () => {
            await incident.updates().create({ state, message: phpTrim(message), user_id: user?.id ?? null });
            await incident
                .fill({
                    state,
                    impact: impact ?? incident.impact,
                    resolved_at: state === 'resolved' ? (incident.resolved_at ?? now()) : null,
                })
                .save();

            return incident.refresh();
        });
        await StatusSubscriptions.incident(updated);

        return updated;
    }

    static action(state: string, opened = false): string {
        if (opened) return 'status_page.incident_open';
        if (state === 'resolved') return 'status_page.incident_resolve';

        return 'status_page.incident_update';
    }
}
