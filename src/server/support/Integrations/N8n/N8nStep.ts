/**
 * App\Support\Integrations\N8n\N8nStep: the "Run an n8n workflow" step. It reads the n8n
 * workflow now, finds its Webhook trigger and POSTs what happened (the trigger, its machine,
 * service and monitor) to the production URL. Then it either goes on as soon as n8n takes
 * it, waits for n8n's answer (a queued call, up to a minute), or waits for the n8n workflow
 * to POST to a one-off callback URL. Whatever n8n sends back is kept on the step, for
 * {{n8n.field}} in later steps and the "A field n8n sent back" check.
 */
import { ConnectionException, Http, type Response } from '@/server/httpClient';
import { route } from '@/server/http/router';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { hashHmac } from '@/server/laravel/hmac';
import { Integration } from '@/server/models/Integration';
import { Machine } from '@/server/models/Machine';
import { Monitor } from '@/server/models/Monitor';
import type { Workflow } from '@/server/models/Workflow';
import { WorkflowRun } from '@/server/models/WorkflowRun';
import type { Workspace } from '@/server/models/Workspace';
import { WorkflowText } from '@/server/support/Workflows/WorkflowText';
import { IntegrationFailed } from '../IntegrationFailed';
import { mbSubstr, truthy } from '../php';
import { PinnedAddress } from '../PinnedAddress';
import { N8nWorkflows } from './N8nWorkflows';

type Row = Record<string, unknown>;
/** WorkflowEngine's StepResult. */
export type StepResult = Row & { state: string; message: string };

const isRow = (value: unknown): value is Row => value !== null && typeof value === 'object' && !Array.isArray(value);
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRow(value) ? Object.values(value) : []);
const str = (value: unknown): string => (value === null || value === undefined || value === false ? '' : value === true ? '1' : String(value));
const filled = (value: unknown): boolean => value !== null && value !== undefined && (typeof value !== 'string' || value.trim() !== '') && !(Array.isArray(value) && value.length === 0);

export class N8nStep {
    static readonly phpClass = 'App\\Support\\Integrations\\N8n\\N8nStep';
    static readonly WAITS = ['no', 'answer', 'callback'];
    static readonly CALL_SECONDS = 15;
    static readonly ANSWER_SECONDS = 60;
    static readonly MAX_CALLBACK_MINUTES = 1440;
    static readonly MAX_RESPONSE_BYTES = 16_000;

    constructor(private readonly workflows: N8nWorkflows = N8nWorkflows.make()) {}

    static make(): N8nStep {
        return app.make<N8nStep>(N8nStep.phpClass, () => new N8nStep());
    }

    async start(run: WorkflowRun, node: Row, rules: Row): Promise<StepResult> {
        const integration = await N8nStep.account(run, rules);
        if (integration === null) return { state: 'failed', message: 'The n8n account is gone. Choose another in the step.' };
        const id = str(rules.workflow).trim();
        let listed: Awaited<ReturnType<N8nWorkflows['find']>>['listed'];
        try {
            ({ listed } = await this.workflows.find(integration, id, filled(rules.node) ? str(rules.node) : null));
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            return { state: 'failed', message: e.reason === IntegrationFailed.NOT_FOUND ? 'That n8n workflow is gone. Choose another in the step.' : e.message };
        }
        const name = listed.name;
        const webhook = listed.webhook;
        if (listed.problem !== null || webhook === null || webhook.url === null || webhook.method === null) {
            return { state: 'failed', message: `${name}: ` + (listed.problem ?? 'it has no webhook ServerOS can call.') };
        }
        if (!listed.active) {
            return { state: 'failed', message: `${name} is off in n8n, so its webhook doesn’t answer. Turn it on from the step, or in n8n.` };
        }

        const wait = N8nStep.WAITS.includes(str(rules.wait ?? 'no')) ? str(rules.wait ?? 'no') : 'no';
        if (wait === 'answer') {
            const { RunN8nWorkflow } = await import('@/server/jobs/RunN8nWorkflow');
            await RunN8nWorkflow.dispatch(run.id, str(node.id), webhook.url, webhook.method, name).afterCommit();

            return {
                state: 'running',
                phase: 'answer',
                timeout: 3,
                expired: `${name} didn’t answer within ${N8nStep.ANSWER_SECONDS} seconds.`,
                message: `Started ${name} in n8n, waiting for its answer`,
            };
        }

        const step = isRow(run.steps?.[str(node.id)]) ? run.steps[str(node.id)] : {};
        const callback = wait === 'callback' ? N8nStep.callbackUrl(run, str(node.id), Math.trunc(Number(step.startedAt ?? 0)) || 0) : null;
        const called = await this.call(webhook.url, webhook.method, await N8nStep.payload(run, node, rules, callback), N8nStep.CALL_SECONDS, name);
        if (called.state === 'failed' || wait === 'no') return called;
        const minutes = N8nStep.minutes(rules.minutes ?? null);

        return {
            state: 'running',
            phase: 'callback',
            timeout: minutes,
            expired: `${name} didn’t call back within ${minutes} ` + (minutes === 1 ? 'minute' : 'minutes') + '.',
            message: `Started ${name} in n8n, waiting up to ${minutes} min for it to call back`,
        };
    }

    /** The queued half of "wait for its answer": the call itself, outside the run's lock. */
    async answer(runId: number, nodeId: string, url: string, method: string, name: string): Promise<void> {
        const run = await WorkflowRun.query().find(runId);
        const node = run === null ? null : listOf(((run.graph ?? {}) as Row).nodes).find((n) => isRow(n) && n.id === nodeId);
        const step = run?.steps?.[nodeId] ?? null;
        if (run === null || !isRow(node) || run.finished() || step?.state !== 'running' || step?.phase !== 'answer') return;

        const result = await this.call(url, method, await N8nStep.payload(run, node, isRow(node.rules) ? node.rules : {}, null), N8nStep.ANSWER_SECONDS, name);
        await N8nStep.finishStep(runId, nodeId, 'answer', result);
    }

    /** app(WorkflowEngine::class)->finishStep(): false when the step isn't waiting any more. */
    static async finishStep(runId: number, nodeId: string, phase: string, result: StepResult): Promise<boolean> {
        const { WorkflowEngine } = await import('@/server/support/Workflows/WorkflowEngine');

        return WorkflowEngine.make().finishStep(runId, nodeId, phase, result);
    }

    /** What the n8n workflow sent to its callback URL. {"error": "…"} fails the step. */
    static callbackResult(body: unknown): StepResult {
        const kept = N8nStep.kept(body);
        const error = isRow(kept) && typeof kept.error === 'string' && kept.error.trim() !== '' ? kept.error.trim() : null;

        return error === null
            ? { state: 'succeeded', message: 'n8n called back', response: kept }
            : { state: 'failed', message: 'n8n called back with an error: ' + mbSubstr(error, 0, 300), response: kept };
    }

    static callbackToken(run: WorkflowRun, nodeId: string, startedAt: number): string {
        return hashHmac('sha256', `n8n-callback:${run.id}:${nodeId}:${startedAt}`, str(config('app.key')));
    }

    static callbackUrl(run: WorkflowRun, nodeId: string, startedAt: number): string {
        return str(config('app.url')).replace(/\/+$/, '') + route('n8n.callback', { run: run.id, node: nodeId, token: N8nStep.callbackToken(run, nodeId, startedAt) }, false);
    }

    static minutes(value: unknown): number {
        const given = Math.trunc(Number(truthy(value) ? value : 30)) || 0;

        return Math.max(1, Math.min(N8nStep.MAX_CALLBACK_MINUTES, given));
    }

    /** What the step sends: what started the run, and the machine, service and monitor it was about. */
    static async payload(run: WorkflowRun, node: Row, rules: Row, callback: string | null): Promise<Row> {
        const workflow = (await run.related<Workflow>('workflow'))!;
        const workspace = (await workflow.related<Workspace>('workspace'))!;
        const trigger = (run.trigger ?? {}) as Row;
        const data: Row = isRow(trigger.data) ? trigger.data : {};

        const machine = data.machine_id !== undefined && data.machine_id !== null ? await Machine.query().where('workspace_id', workspace.id).find(Math.trunc(Number(data.machine_id))) : null;
        let service: Row | null = null;
        if (typeof data.service_key === 'string' && machine !== null) {
            const found = listOf(((machine.inventory ?? {}) as Row).services).find((s) => isRow(s) && s.key === data.service_key);
            if (isRow(found)) {
                const details = isRow(found.details) ? found.details : {};
                service = Object.fromEntries(
                    Object.entries({
                        key: found.key,
                        name: str(found.name ?? found.key),
                        status: typeof found.status === 'string' ? found.status : null,
                        kind: typeof found.kind === 'string' ? found.kind : null,
                        managed: details.managed === 'true',
                    }).filter(([, v]) => v !== null),
                );
            }
        }
        if (service === null && typeof data.service === 'string') service = { name: data.service };
        const monitor = data.monitor_id !== undefined && data.monitor_id !== null ? await Monitor.query().where('workspace_id', workspace.id).find(Math.trunc(Number(data.monitor_id))) : null;

        const input = str(rules.body).trim();
        const rendered = input === '' ? null : await WorkflowText.render(input, run);
        let decoded: unknown = null;
        if (rendered !== null) {
            try {
                decoded = JSON.parse(rendered);
            } catch {
                decoded = null;
            }
        }

        const out: Row = {
            event: str(trigger.kind ?? 'manual'),
            summary: str(trigger.summary ?? ''),
            test: Boolean(data.test ?? false),
            workspace: { name: workspace.name, slug: workspace.slug, url: workspace.url() },
            workflow: {
                id: workflow.id,
                name: workflow.name,
                run: run.id,
                run_url: workspace.url(`/workflows/${workflow.id}?run=${run.id}`),
                step: str(node.id),
            },
            trigger: data,
            machine:
                machine === null
                    ? null
                    : {
                          id: machine.id,
                          name: machine.name,
                          ip: machine.ip_address,
                          online: machine.isOnline(),
                          cpu_percent: machine.cpu_percent,
                          memory_used_mb: machine.memory_used_mb,
                          disk_percent: machine.fullestDisk(),
                          load_1: machine.load_1,
                          last_seen_at: machine.last_seen_at?.toIso8601String() ?? null,
                          url: workspace.url(`/machines/${machine.id}`),
                      },
            service,
            monitor:
                monitor === null
                    ? null
                    : {
                          id: monitor.id,
                          name: monitor.name,
                          type: monitor.type,
                          target: monitor.target(),
                          status: monitor.status,
                          last_error: monitor.last_error,
                          response_ms: monitor.last_response_ms,
                          last_checked_at: monitor.last_checked_at?.toIso8601String() ?? null,
                          url: workspace.url(`/monitors/${monitor.id}`),
                      },
            input: rendered === null ? null : decoded !== null && typeof decoded === 'object' ? decoded : rendered,
            callback_url: callback,
        };

        return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== null));
    }

    private async call(url: string, method: string, payload: Row, seconds: number, name: string): Promise<StepResult> {
        let options: Record<string, unknown>;
        try {
            options = await PinnedAddress.options(url, null);
        } catch (e) {
            if (!(e instanceof IntegrationFailed)) throw e;
            return { state: 'failed', message: e.message };
        }

        const start = process.hrtime.bigint();
        let response: Response;
        try {
            response = await Http.timeout(seconds).connectTimeout(5).withHeaders({ 'User-Agent': 'ServerOS-Workflows/1.0' }).withOptions(options).acceptJson().send(method, url, { json: payload });
        } catch (e) {
            if (!(e instanceof ConnectionException)) throw e;
            return {
                state: 'failed',
                message: e.message.toLowerCase().includes('timed out') ? `${name} didn’t answer within ${seconds} seconds.` : 'n8n couldn’t be reached. Check it’s running and its address hasn’t changed.',
            };
        }
        const ms = Math.round(Number(process.hrtime.bigint() - start) / 1e6);

        if (response.status() === 404) {
            return { state: 'failed', message: `n8n says ${name}’s webhook isn’t registered. Check it’s on in n8n and its path hasn’t changed.` };
        }
        if (!response.successful()) {
            const said = N8nStep.said(response);

            return { state: 'failed', status: response.status(), message: `${name} answered ${response.status()}` + (said === null ? '.' : `: ${said}`) };
        }

        return {
            state: 'succeeded',
            status: response.status(),
            response: N8nStep.kept(response.json() ?? response.body()),
            message: `${name} answered ${response.status()} in ${ms} ms`,
        };
    }

    /** What's kept of an answer: JSON as it came, text up to 2,000 characters, nothing bigger than 16 KB. */
    private static kept(body: unknown): unknown {
        if (typeof body === 'string') {
            const trimmed = body.trim();

            return trimmed === '' ? null : mbSubstr(trimmed, 0, 2000);
        }
        if (body === null || typeof body !== 'object') return ['number', 'boolean'].includes(typeof body) ? body : null;

        return Buffer.byteLength(JSON.stringify(body)) > N8nStep.MAX_RESPONSE_BYTES ? { _truncated: true } : body;
    }

    private static said(response: Response): string | null {
        const message = response.json('message');

        return typeof message === 'string' && message.trim() !== '' ? mbSubstr(message.trim(), 0, 300) : null;
    }

    static async account(run: WorkflowRun, rules: Row): Promise<Integration | null> {
        const workflow = (await run.related<Workflow>('workflow'))!;

        return Integration.query()
            .where('workspace_id', workflow.workspace_id)
            .where('provider', 'n8n')
            .find(Math.trunc(Number(rules.integration ?? 0)) || 0);
    }
}
