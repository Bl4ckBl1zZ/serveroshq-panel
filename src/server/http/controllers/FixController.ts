/**
 * App\Http\Controllers\FixController (app/Http/Controllers/FixController.php): the server
 * agent's page, where people ask it to look into a problem and approve what it proposes.
 *
 *   index    GET   {workspace}/fixes                    workspace.fixes.index    (workspace/Fixes)
 *   store    POST  {workspace}/fixes                    workspace.fixes.store    #[Audited]
 *   approve  POST  {workspace}/fixes/{fix}/approve      workspace.fixes.approve  #[Audited]
 *   decline  POST  {workspace}/fixes/{fix}/decline      workspace.fixes.decline  #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { WorkspacePermission } from '@/server/enums/WorkspacePermission';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { DiagnoseFix } from '@/server/jobs/DiagnoseFix';
import { Activity } from '@/server/models/Activity';
import { AgentFix } from '@/server/models/AgentFix';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { inventoryServices, isArr } from '@/server/support/Ai/php';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';
import { FixActions } from '@/server/support/Fixes/FixActions';
import { FixAllowance } from '@/server/support/Fixes/FixAllowance';
import { FixRunner } from '@/server/support/Fixes/FixRunner';
import { filled } from '@/server/support/Integrations/php';
import { inertia } from '../inertia';
import { toRoute } from '../redirect';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { store: Audited, approve: Audited, decline: Audited };

export const index: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const fixes = await AgentFix.query().where('workspace_id', workspace.id).with('machine').latest().limit(100).get();
    const wanted = Number.parseInt(String(req.queryParam('fix', '') ?? ''), 10);
    const selected = fixes.find((f) => f.id === (Number.isNaN(wanted) ? 0 : wanted)) ?? fixes[0] ?? null;
    const user = req.user<User>() as User;
    const manages = await workspace.allows(user, WorkspacePermission.ManageMachines);

    const rows: Record<string, unknown>[] = [];
    for (const f of fixes) {
        const machine = (await f.related<Machine>('machine')) as Machine;
        rows.push({
            id: f.id,
            title: f.title ?? (f.service_name ? `Looking into ${f.service_name}` : `Looking into ${machine.name}`),
            state: f.state,
            machine: machine.name,
            service: f.service_name,
            createdAt: f.created_at?.toIso8601String() ?? null,
        });
    }

    const machines: Record<string, unknown>[] = [];
    for (const m of await workspace.machines().orderBy('name').get()) {
        const services = inventoryServices(m.inventory).map((s) => ({ key: s.key, name: s.name ?? s.key, status: s.status ?? null }));
        services.sort((a, b) => {
            const ra = a.status === 'running' ? 1 : 0;
            const rb = b.status === 'running' ? 1 : 0;
            if (ra !== rb) return ra - rb;
            const na = String(a.name);
            const nb = String(b.name);
            return na < nb ? -1 : na > nb ? 1 : 0;
        });
        machines.push({ id: m.id, name: m.name, services });
    }

    return inertia('workspace/Fixes', {
        workspace: await workspace.toPageProps(),
        fixes: rows,
        selected: selected === null ? null : await detail(selected, manages),
        machines,
        can: {
            start: manages && workspace.hasAutomations(),
            approve: manages,
        },
        twoFactor: user.hasEnabledTwoFactorAuthentication(),
        planAllows: workspace.hasAutomations(),
        allowed: Object.values(FixActions.TYPES),
        allowance: await FixAllowance.for(workspace),
    });
};

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);
    if (!workspace.hasAutomations()) {
        throw ValidationException.withMessages({ machine: 'Your workspace doesn’t include the server agent.' });
    }
    const data = await req.validate({
        machine: ['required', 'integer', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
        service: ['nullable', 'string', 'max:300'],
        note: ['nullable', 'string', 'max:1000'],
    });
    const why = await FixAllowance.refuse(workspace);
    if (why !== null) {
        throw ValidationException.withMessages({ limit: why });
    }
    const machine = (await workspace.machines().findOrFail(Number(data.machine))) as Machine;
    let service: Record<string, unknown> | null = null;
    if (filled(data.service ?? null)) {
        const services = isArr((machine.inventory as Record<string, unknown> | null)?.services) ? Object.values((machine.inventory as Record<string, unknown>).services as object) : [];
        service = (services.find((s) => isArr(s) && (s as Record<string, unknown>).key === data.service) as Record<string, unknown> | undefined) ?? null;
        if (service === null) {
            throw ValidationException.withMessages({ service: `That service isn’t on ${machine.name}.` });
        }
    }
    const user = req.user<User>() as User;
    const fix = await AgentFix.query().create({
        workspace_id: workspace.id,
        machine_id: machine.id,
        service_key: service?.key ?? null,
        service_name: service?.name ?? null,
        user_id: user.id,
        source: 'manual',
        note: data.note ?? null,
        state: 'investigating',
    });
    await Activity.record(workspace, 'fix.start', (service?.name as string | undefined) ?? machine.name, machine, user, { fix: fix.id });
    await DiagnoseFix.dispatch(fix.id);

    return toRoute('workspace.fixes.index', { workspace: workspace.slug, fix: fix.id });
};

export const approve: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const fix = req.routeParameter<AgentFix>('fix');
    abortUnless(fix.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const user = req.user<User>() as User;
    if (!user.hasEnabledTwoFactorAuthentication()) {
        throw ValidationException.withMessages({ approve: 'Turn on two-factor authentication to approve fixes: they act on your machines.' });
    }
    try {
        await FixRunner.make().approve(fix, user);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        throw ValidationException.withMessages({ approve: e.message });
    }

    return toRoute('workspace.fixes.index', { workspace: workspace.slug, fix: fix.id });
};

export const decline: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const fix = req.routeParameter<AgentFix>('fix');
    abortUnless(fix.workspace_id === workspace.id, 404);
    await Gate.authorize('manageMachines', workspace);
    try {
        await FixRunner.make().decline(fix, req.user<User>() as User);
    } catch (e) {
        if (!(e instanceof RuntimeException)) throw e;
        throw ValidationException.withMessages({ approve: e.message });
    }

    return toRoute('workspace.fixes.index', { workspace: workspace.slug, fix: fix.id });
};

async function detail(fix: AgentFix, seesOutput: boolean): Promise<Record<string, unknown>> {
    const evidence = (fix.evidence ?? {}) as Record<string, unknown>;
    const machine = (await fix.related<Machine>('machine')) as Machine;
    const by = await fix.related<User | null>('user');
    const decider = await fix.related<User | null>('decider');
    const results = fix.results ?? [];
    const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : isArr(v) ? Object.values(v) : []);

    return {
        id: fix.id,
        title: fix.title,
        state: fix.state,
        machine: machine.name,
        service: fix.service_name,
        note: fix.note,
        cause: fix.cause,
        explanation: fix.explanation,
        confidence: fix.confidence,
        model: fix.model,
        error: fix.error,
        steps: (fix.actions ?? []).map((a, i) => {
            const result = results[i] ?? null;
            let shown: unknown = result;
            if (isArr(result) && !seesOutput) {
                const { log: _log, ...rest } = result as Record<string, unknown>;
                void _log;
                shown = rest;
            }
            return { ...a, label: FixActions.TYPES[a.type as string] ?? a.type, result: shown };
        }),
        logs: seesOutput ? list(evidence.logs).slice(-30) : [],
        errors: seesOutput ? list(evidence.errors).slice(-10) : [],
        by: by?.name ?? null,
        decidedBy: decider?.name ?? null,
        createdAt: fix.created_at?.toIso8601String() ?? null,
        decidedAt: fix.decided_at?.toIso8601String() ?? null,
        finishedAt: fix.finished_at?.toIso8601String() ?? null,
    };
}
