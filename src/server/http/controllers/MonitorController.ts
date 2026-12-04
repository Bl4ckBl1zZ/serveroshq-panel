/**
 * App\Http\Controllers\MonitorController (app/Http/Controllers/MonitorController.php).
 *
 *   index         GET     {workspace}/monitors                  (workspace/Monitors)
 *   show          GET     {workspace}/monitors/{monitor}        (workspace/MonitorShow)
 *   store         POST    {workspace}/monitors                  #[Audited]
 *   update        PUT     {workspace}/monitors/{monitor}        #[Audited]
 *   pause         PATCH   {workspace}/monitors/{monitor}/pause  #[Audited]
 *   check         POST    {workspace}/monitors/{monitor}/check  #[NotAudited]
 *   destroy       DELETE  {workspace}/monitors/{monitor}        #[Audited]
 *   updateAlerts  PUT     {workspace}/monitor-alerts            #[Audited]
 *   testAlert     POST    {workspace}/monitor-alerts/test       #[NotAudited]
 */
import { sql } from 'kysely';
import { Gate } from '@/server/auth/gate';
import { config } from '@/server/laravel/config';
import { defer } from '@/server/laravel/defer';
import { now } from '@/server/laravel/clock';
import { Rule } from '@/server/laravel/validation';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { Activity } from '@/server/models/Activity';
import type { Machine } from '@/server/models/Machine';
import { Monitor } from '@/server/models/Monitor';
import type { StatusIncident } from '@/server/models/StatusIncident';
import type { Workspace } from '@/server/models/Workspace';
import type { WorkspaceStatusPage } from '@/server/models/WorkspaceStatusPage';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { Audited, NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { AppReleases } from '@/server/support/Deploys/AppReleases';
import { ServiceLabels } from '@/server/support/Deploys/ServiceLabels';
import { TelegramWebhooks } from '@/server/support/Integrations/Telegram/TelegramWebhooks';
import { AlertKinds } from '@/server/support/Monitors/AlertKinds';
import { hostResolver } from '@/server/support/Monitors/HostResolver';
import { MonitorAlerts } from '@/server/support/Monitors/MonitorAlerts';
import { MonitorReport } from '@/server/support/Monitors/MonitorReport';
import { MonitorRunner } from '@/server/support/Monitors/MonitorRunner';
import { MonitorSettings } from '@/server/support/Monitors/MonitorSettings';
import { TelegramAlerts } from '@/server/support/Monitors/TelegramAlerts';
import { parseUrlHost } from '@/server/laravel/php';
import { phpRound } from '@/server/support/Integrations/cloud';
import { inertia } from '../inertia';
import { back, toRoute } from '../redirect';
import { abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    store: Audited,
    update: Audited,
    pause: Audited,
    check: NotAudited('Runs the check now; what it finds is recorded as usual'),
    destroy: Audited,
    updateAlerts: Audited,
    testAlert: NotAudited('Sends a test alert; nothing changes'),
};

export const RANGES: Record<string, number> = { '24h': 24, '7d': 168 };

const phpTrim = (s: string) => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

export const index: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const monitors = await workspace.monitors().with('machine').orderBy('name').get();
    const pausedBy = await pausedByOf(
        workspace,
        monitors.filter((m) => m.paused).map((m) => m.name),
    );
    const page = await workspace.related<WorkspaceStatusPage | null>('fleetStatusPage');

    const rows: Record<string, unknown>[] = [];
    for (const m of monitors) {
        const machine = await m.related<Machine | null>('machine');
        rows.push({
            ...m.toPageProps(),
            machine: machine ? { id: machine.id, name: machine.name, provider: machine.provider } : null,
            service: serviceFor(m, machine),
            pausedBy: m.paused ? (pausedBy[m.name] ?? null) : null,
        });
    }

    const incidents = (await workspace
        .statusIncidents()
        .scope('shown')
        .with('updates', 'machine')
        .orderBy(sql`resolved_at is null`, 'desc')
        .orderByDesc('started_at')
        .limit(30)
        .get()) as StatusIncident[];
    const incidentRows: Record<string, unknown>[] = [];
    for (const incident of incidents) incidentRows.push({ ...(await incident.toReport(true)), machineId: incident.machine_id });

    return inertia('workspace/Monitors', {
        workspace: await workspace.toPageProps(),
        monitors: rows,
        uptime: overallUptime(monitors),
        machines: await machinesOf(workspace),
        limit: workspace.monitorLimit(),
        minInterval: workspace.minMonitorInterval(),
        alerts: await AlertKinds.props(workspace, await Gate.allows('manageMachines', workspace)),
        incidents: incidentRows,
        statusPage: {
            available: workspace.hasFleetStatusPage(),
            set: page !== null,
            live: page !== null ? Boolean(await page.live()) : false,
            url: page ? `${String(config('app.url') ?? '').replace(/\/+$/, '')}/status/${page.slug}` : null,
            shown: page ? await shownOnStatusPage(page, monitors) : 0,
        },
    });
};

async function shownOnStatusPage(page: WorkspaceStatusPage, monitors: Monitor[]): Promise<number> {
    const covered = (await page.coveredMachines()).map((m) => m.id);
    const picked = (page.monitors ?? []) as number[];

    return monitors.filter((m) => !m.paused && (picked.includes(m.id) || (m.machine_id != null && covered.includes(m.machine_id)))).length;
}

function overallUptime(monitors: Monitor[]): number | null {
    const cutoff = now().subDays(29).toDateString();
    let checks = 0;
    let ok = 0;
    for (const monitor of monitors.filter((m) => !m.paused)) {
        for (const [day, counts] of Object.entries((monitor.daily ?? {}) as Record<string, number[]>)) {
            if (day >= cutoff) {
                checks += Number(counts[0] ?? 0);
                ok += Number(counts[1] ?? 0);
            }
        }
    }

    return checks === 0 ? null : phpRound((ok / checks) * 100, 3);
}

async function pausedByOf(workspace: Workspace, names: string[]): Promise<Record<string, { name: string | null; at: string }>> {
    if (names.length === 0) return {};

    const entries = await Activity.query().where('workspace_id', workspace.id).where('action', 'monitor.pause').whereIn('subject', names).with('user').orderBy('id').get();
    const out: Record<string, { name: string | null; at: string }> = {};
    for (const a of entries) {
        out[String(a.subject ?? '')] = { name: (await ActivityLine.actor(a))?.name ?? null, at: a.created_at!.toIso8601String() };
    }

    return out;
}

function serviceFor(monitor: Monitor, machine: Machine | null): { name: string; image: string | null; icon: string | null } | null {
    const inventory = (machine?.inventory ?? null) as { services?: unknown } | null;
    const services = inventory?.services;
    if (machine === null || services === null || services === undefined || typeof services !== 'object') return null;

    const host = String((monitor.type === 'tcp' ? monitor.host : parseUrlHost(String(monitor.url ?? ''))) ?? '').toLowerCase();
    const label = host.split('.')[0];
    const name = (s: Record<string, unknown>) => (AppReleases.parse(typeof s.name === 'string' ? s.name : null)?.app ?? String(s.name ?? '')).toLowerCase();
    const list = (Array.isArray(services) ? services : Object.values(services)) as unknown[];
    const match = list.find((s): s is Record<string, unknown> => {
        if (s === null || typeof s !== 'object' || Array.isArray(s)) return false;
        const service = s as Record<string, unknown>;
        const ports = Array.isArray(service.ports) ? service.ports : service.ports === undefined || service.ports === null ? [] : [service.ports];
        return (monitor.type === 'tcp' && ports.includes(monitor.port)) || (label !== '' && name(service) === label);
    });
    if (match === undefined) return null;
    const details = (match.details ?? null) as Record<string, unknown> | null;
    const image = match.image ?? details?.image ?? null;

    return {
        name: ServiceLabels.for(machine, match) ?? name(match),
        image: typeof image === 'string' ? image : null,
        icon: ServiceLabels.iconUrl(machine, match),
    };
}

function own(workspace: Workspace, monitor: Monitor): void {
    abortUnless(monitor.workspace_id === workspace.id, 404);
}

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const monitor = req.routeParameter<Monitor>('monitor');
    own(workspace, monitor);
    const range = ((await req.validate({ range: ['nullable', Rule.in(Object.keys(RANGES))] })).range as string | null | undefined) ?? '24h';
    const report = new MonitorReport(monitor);

    return inertia('workspace/MonitorShow', {
        workspace: await workspace.toPageProps(),
        monitor: monitor.toPageProps(),
        machines: await machinesOf(workspace),
        minInterval: workspace.minMonitorInterval(),
        range,
        figures: await report.figures(),
        chart: await report.chart(range),
        days: await report.days(),
        incidents: await report.incidents(),
        checks: await report.checks(),
    });
};

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);

    const full = await MonitorSettings.limitReached(workspace);
    if (full !== null) throw ValidationException.withMessages({ name: full });

    const monitor = await workspace.monitors().create({
        ...(await MonitorSettings.make().validate(req.all(), workspace)),
        status: 'pending',
        next_check_at: now(),
    });

    await Activity.record(workspace, 'monitor.add', monitor.name, await monitor.related<Machine | null>('machine'), null, { target: monitor.target() });

    const runner = MonitorRunner.make();
    await defer(async () => {
        const fresh = await Monitor.query().with('workspace').find(monitor.id);
        if (fresh) await runner.run([fresh]);
    });

    return toRoute('workspace.monitors.show', { workspace: workspace.slug, monitor: monitor.id });
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const monitor = req.routeParameter<Monitor>('monitor');
    own(workspace, monitor);
    await Gate.authorize('manageMachines', workspace);

    await MonitorSettings.update(monitor, await MonitorSettings.make().validate(req.all(), workspace));
    await Activity.record(workspace, 'monitor.update', monitor.name, await monitor.related<Machine | null>('machine'));

    return back();
};

export const pause: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const monitor = req.routeParameter<Monitor>('monitor');
    own(workspace, monitor);
    await Gate.authorize('manageMachines', workspace);
    const { paused } = await req.validate({ paused: ['required', 'boolean'] });
    const on = paused === true || paused === 1 || paused === '1' || paused === 'true';

    await MonitorSettings.pause(monitor, on);
    await Activity.record(workspace, on ? 'monitor.pause' : 'monitor.resume', monitor.name, await monitor.related<Machine | null>('machine'));

    return back();
};

export const check: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const monitor = req.routeParameter<Monitor>('monitor');
    own(workspace, monitor);
    await Gate.authorize('manageMachines', workspace);

    await MonitorRunner.make().run([await monitor.load('workspace')]);

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const monitor = req.routeParameter<Monitor>('monitor');
    own(workspace, monitor);
    await Gate.authorize('manageMachines', workspace);

    await Activity.record(workspace, 'monitor.remove', monitor.name);
    await monitor.delete();

    return toRoute('workspace.monitors.index', { workspace: workspace.slug });
};

export const updateAlerts: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);

    const data = await req.validate(
        {
            email: ['required', 'boolean'],
            webhook: ['nullable', 'string', 'max:2000', 'url:https'],
            ...TelegramAlerts.rules(),
            muted: ['sometimes', 'array'],
            'muted.*': ['string', Rule.in(AlertKinds.keys())],
        },
        TelegramAlerts.messages(),
    );
    const webhook = typeof data.webhook === 'string' && phpTrim(data.webhook) !== '' ? phpTrim(data.webhook) : null;

    if (webhook !== null && (await hostResolver().resolve(String(parseUrlHost(webhook) ?? ''))).length === 0) {
        throw ValidationException.withMessages({ webhook: 'That address can’t be reached from the panel.' });
    }
    const telegram = TelegramAlerts.merge(workspace, data);

    const given = 'muted' in data ? (Array.isArray(data.muted) ? data.muted : Object.values((data.muted ?? {}) as Record<string, unknown>)) : null;
    const muted = given !== null ? AlertKinds.keys().filter((key) => given.includes(key)) : AlertKinds.muted(workspace);

    const email = data.email === true || data.email === 1 || data.email === '1' || data.email === 'true';
    const previousToken = workspace.alert_telegram_token ?? null;
    await workspace
        .forceFill({
            alert_email: email,
            alert_webhook_url: webhook,
            alert_telegram_chat: telegram.chat,
            alert_telegram_token: telegram.token,
            alert_muted: muted,
        })
        .save();
    await Activity.record(workspace, 'alerts.update', null, null, null, { email, webhook: webhook !== null, telegram: telegram.chat !== null, muted });
    await TelegramWebhooks.make().sync(workspace, previousToken);

    return back();
};

export const testAlert: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageMachines', workspace);

    if (req.input('channel') === 'telegram') {
        const rules = TelegramAlerts.rules();
        const data = await req.validate({ ...rules, telegram_chat: ['required', ...rules.telegram_chat] }, TelegramAlerts.messages());
        const telegram = TelegramAlerts.merge(workspace, data);
        const error = telegram.chat === null || telegram.token === null ? 'Add the chat id first.' : await new TelegramAlerts().test(workspace, telegram.token, telegram.chat);

        return json({ ok: error === null, error });
    }

    const { webhook } = await req.validate({ webhook: ['required', 'string', 'max:2000', 'url:https'] });
    const error = await MonitorAlerts.make().test(workspace, String(webhook));

    return json({ ok: error === null, error });
};

async function machinesOf(workspace: Workspace): Promise<{ id: number; name: string; ip: string | null }[]> {
    const machines = await workspace.machines().orderBy('name').select('id', 'name', 'ip_address').get();

    return machines.map((m) => ({ id: m.id, name: m.name, ip: m.ip_address ?? null }));
}
