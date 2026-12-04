/**
 * App\Support\Workflows\WorkflowInputs (app/Support/Workflows/WorkflowInputs.php): what the
 * editor offers in its pickers, and the sample data a test run of a workflow gets.
 */
import { DaemonJob } from '@/server/models/DaemonJob';
import { Integration } from '@/server/models/Integration';
import type { Machine } from '@/server/models/Machine';
import type { ProjectEnvironment } from '@/server/models/ProjectEnvironment';
import type { Workflow } from '@/server/models/Workflow';
import type { Workspace } from '@/server/models/Workspace';
import { isArr, toInt } from '@/server/support/Ai/php';

export interface InputService {
    key: string;
    name: string;
    managed: boolean;
    container: boolean;
}

export interface InputOptions {
    machines: { id: number; name: string; services: InputService[]; deploys: string[] }[];
    monitors: { id: number; name: string }[];
    projects: { id: number; name: string; environments: { id: number; name: string; source: number | null }[] }[];
    n8n: { id: number; label: string; failing: boolean }[];
}

export class WorkflowInputs {
    static async options(workspace: Workspace): Promise<InputOptions> {
        const machines = await workspace.machines().orderBy('name').get();
        const ids = machines.map((m) => m.id);
        const jobs = ids.length === 0 ? [] : await DaemonJob.query().whereIn('machine_id', ids).where('kind', 'deploy').whereNotNull('service').select('machine_id', 'service').distinct().get();
        const deploys = new Map<number, string[]>();
        for (const job of jobs) {
            const list = deploys.get(job.machine_id) ?? [];
            if (job.service !== null && job.service !== '' && job.service !== '0' && !list.includes(job.service)) list.push(job.service);
            deploys.set(job.machine_id, list);
        }

        const projects = [];
        for (const p of await workspace.projects().orderBy('name').get()) {
            const environments = await p.related<ProjectEnvironment[]>('environments');
            projects.push({
                id: p.id,
                name: p.name,
                environments: environments.filter((e) => e.pull_request === null).map((e) => ({ id: e.id, name: e.name, source: e.source_id })),
            });
        }

        return {
            machines: machines.map((m) => ({ id: m.id, name: m.name, services: WorkflowInputs.services(m), deploys: deploys.get(m.id) ?? [] })),
            monitors: (await workspace.monitors().orderBy('name').get()).map((m) => ({ id: m.id, name: m.name })),
            projects,
            n8n: (await workspace.integrations().where('provider', 'n8n').orderBy('label').get()).map((i) => ({ id: i.id, label: i.label, failing: i.status === Integration.FAILING })),
        };
    }

    static async sampleData(workflow: Workflow): Promise<Record<string, unknown>> {
        const rules = workflow.triggerRules();
        const workspace = await workflow.related<Workspace>('workspace');
        let machine: Machine | null = rules.machine_id !== undefined && rules.machine_id !== null && rules.machine_id !== '' ? await workspace.machines().whereKey(toInt(rules.machine_id)).first() : null;
        machine ??= await workspace.machines().orderBy('name').first();
        const inventory = machine?.inventory as Record<string, unknown> | null | undefined;
        const services = isArr(inventory) && isArr(inventory.services) ? Object.values(inventory.services) : [];
        const service = (services.find((s) => isArr(s) && ((rules.service ?? '') === '' || [s.key ?? null, s.name ?? null].includes(rules.service as string))) ?? null) as Record<string, unknown> | null;

        let serviceName: unknown;
        if (workflow.trigger === 'deploy.finished') {
            serviceName = rules.service ?? (await DaemonJob.query().where('machine_id', machine?.id ?? null).where('kind', 'deploy').latest().value('service'));
        } else {
            serviceName = service?.name ?? null;
        }

        const sample: Record<string, unknown> = {
            test: true,
            machine_id: machine?.id ?? null,
            machine: machine?.name ?? null,
            service_key: service?.key ?? null,
            service: serviceName ?? null,
            outcome: workflow.trigger === 'deploy.finished' ? 'succeeded' : null,
            ref: workflow.trigger === 'webhook' ? 'refs/heads/main' : null,
        };

        return Object.fromEntries(Object.entries(sample).filter(([, v]) => v !== null && v !== undefined));
    }

    private static services(machine: Machine): InputService[] {
        const inventory = machine.inventory as Record<string, unknown> | null;
        const list = isArr(inventory) && isArr(inventory.services) ? Object.values(inventory.services) : [];
        const services: InputService[] = [];
        for (const s of list) {
            if (!isArr(s) || typeof s.key !== 'string' || !/^(docker|systemd):/.test(s.key)) continue;
            services.push({
                key: s.key,
                name: String(s.name ?? s.key),
                managed: (isArr(s.details) ? s.details.managed : null) === 'true',
                container: s.key.startsWith('docker:'),
            });
        }

        return services;
    }
}
