/**
 * App\Http\Controllers\WorkspaceLogStoreController (app/Http/Controllers/WorkspaceLogStoreController.php):
 * Settings › Log storage, the workspace's own Postgres for its log lines.
 *
 *   show     GET     {workspace}/settings/log-storage          (workspace/settings/LogStorage)
 *   update   PUT     {workspace}/settings/log-storage          #[Audited]
 *   test     POST    {workspace}/settings/log-storage/test     #[Audited]
 *   enable   POST    {workspace}/settings/log-storage/enable   #[Audited]
 *   disable  POST    {workspace}/settings/log-storage/disable  #[Audited]
 *   destroy  DELETE  {workspace}/settings/log-storage          #[Audited]
 */
import { Gate } from '@/server/auth/gate';
import { Plan } from '@/server/enums/Plan';
import { config } from '@/server/laravel/config';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { Activity } from '@/server/models/Activity';
import type { Workspace } from '@/server/models/Workspace';
import { WorkspaceLogStore } from '@/server/models/WorkspaceLogStore';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Edition } from '@/server/support/Edition';
import { filled } from '@/server/support/Integrations/php';
import { LogStore } from '@/server/support/Logs/LogStore';
import { hostResolver } from '@/server/support/Monitors/HostResolver';
import { Inertia, inertia } from '../inertia';
import { back } from '../redirect';
import type { Request } from '../Request';
import type { Handler } from '../types';

export const audit: ControllerAudit = { update: Audited, test: Audited, enable: Audited, disable: Audited, destroy: Audited };

const FIELDS = ['host', 'port', 'database', 'username', 'password'];

const phpTrim = (s: string, chars = ' \t\n\r\0\x0B') => {
    let start = 0;
    let end = s.length;
    while (start < end && chars.includes(s[start])) start++;
    while (end > start && chars.includes(s[end - 1])) end--;
    return s.slice(start, end);
};

async function storeOf(workspace: Workspace): Promise<WorkspaceLogStore | null> {
    return WorkspaceLogStore.query().where('workspace_id', workspace.id).first();
}

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const store = await storeOf(workspace);

    return inertia('workspace/settings/LogStorage', {
        workspace: await workspace.toPageProps(),
        canManage: await Gate.allows('manageSettings', workspace),
        planAllows: workspace.hasOwnLogStorage(),
        egressIp: config('serveros.egress_ip') ?? null,
        retentionDays: Plan.logRetentionDays(workspace.effectivePlan() ?? Plan.Business),
        store:
            store === null
                ? null
                : {
                      host: store.host,
                      port: store.port,
                      database: store.database,
                      username: store.username,
                      hasPassword: store.password !== '',
                      enabled: store.enabled,
                      prune: store.prune,
                      status: store.status,
                      lastError: store.last_error,
                      lastOkAt: store.last_ok_at?.toIso8601String() ?? null,
                  },
    });
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await authorizeChange(workspace);
    let store = await storeOf(workspace);
    const data = await connectionFrom(req, store);
    const { prune } = await req.validate({ prune: ['required', 'boolean'] });

    store ??= new WorkspaceLogStore().fill({ workspace_id: workspace.id, driver: 'pgsql', enabled: false });
    store.fill({ ...data, prune: prune === true || prune === 1 || prune === '1' });

    const moved = store.isDirty(FIELDS);
    if (store.exists && store.enabled && moved) {
        const problem = await LogStore.test(store);
        if (problem !== null) throw ValidationException.withMessages({ connection: problem });
        await LogStore.install(store);
        store.fill({ status: 'ok', last_error: null, last_ok_at: now() });
    }

    if (!store.isDirty()) {
        AuditContext.nothingChanged();

        return back();
    }

    const created = !store.exists;
    await store.save();
    await LogStore.flush();

    const meta: Record<string, unknown> = {
        added: created ? true : null,
        connection: !created && moved ? true : null,
        prune: store.wasChanged('prune') || created ? store.prune : null,
    };
    await Activity.record(workspace, 'workspace.log_storage_update', store.host, null, null, Object.fromEntries(Object.entries(meta).filter(([, v]) => v !== null)));

    return back();
};

export const test: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await authorizeChange(workspace);
    const store = await storeOf(workspace);

    let trial: WorkspaceLogStore;
    if (req.filled('host')) {
        trial = (store?.replicate() ?? new WorkspaceLogStore().fill({ driver: 'pgsql' })).fill(await connectionFrom(req, store));
        trial.workspace_id = workspace.id;
    } else if (store !== null) {
        trial = store;
    } else {
        throw ValidationException.withMessages({ host: __('Enter the database’s host first.') });
    }

    const problem = await LogStore.test(trial);
    if (trial === store) {
        if (problem === null) await LogStore.markOk(workspace);
        else await store.forceFill({ status: 'unreachable', last_error: problem }).save();
    }
    AuditContext.nothingChanged();

    if (problem !== null) throw ValidationException.withMessages({ connection: problem });

    return back();
};

export const enable: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await authorizeChange(workspace);
    const store = await storeOf(workspace);
    if (store === null) throw ValidationException.withMessages({ host: __('Save the connection first.') });

    if (store.enabled) {
        AuditContext.nothingChanged();

        return back();
    }
    const problem = await LogStore.test(store);
    if (problem !== null) {
        await store.forceFill({ status: 'unreachable', last_error: problem }).save();
        throw ValidationException.withMessages({ connection: problem });
    }

    await LogStore.install(store);
    await store.forceFill({ enabled: true, status: 'ok', last_error: null, last_ok_at: now() }).save();
    await LogStore.flush();

    await Activity.record(workspace, 'workspace.log_storage_enable', store.host);
    Inertia.flash('toast', { type: 'success', message: __('New log lines now go to your database.') });

    return back();
};

export const disable: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageSettings', workspace);
    const store = await storeOf(workspace);

    if (store === null || !store.enabled) {
        AuditContext.nothingChanged();

        return back();
    }

    await store.forceFill({ enabled: false }).save();
    await LogStore.flush();

    await Activity.record(workspace, 'workspace.log_storage_disable', store.host);
    Inertia.flash('toast', { type: 'success', message: __('New log lines go to ServerOS again.') });

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageSettings', workspace);
    const store = await storeOf(workspace);

    if (store === null) {
        AuditContext.nothingChanged();

        return back();
    }
    if (store.enabled) throw ValidationException.withMessages({ connection: __('Turn it off before removing it.') });

    await store.delete();
    await LogStore.flush();

    await Activity.record(workspace, 'workspace.log_storage_remove', store.host);
    Inertia.flash('toast', { type: 'success', message: __('Removed the connection. Lines already in that database are still there.') });

    return back();
};

async function authorizeChange(workspace: Workspace): Promise<void> {
    await Gate.authorize('manageSettings', workspace);
    if (!workspace.hasOwnLogStorage()) {
        throw ValidationException.withMessages({
            host: Edition.selfHosted() ? __('Logs in your own database need a ServerOS license.') : __('Logs in your own database come with Scale.'),
        });
    }
}

async function connectionFrom(req: Request, store: WorkspaceLogStore | null): Promise<{ host: string; port: number; database: string; username: string; password: string }> {
    const data = await req.validate(
        {
            host: ['required', 'string', 'max:253', 'regex:/^[A-Za-z0-9.\\-:\\[\\]]+$/'],
            port: ['required', 'integer', 'between:1,65535'],
            database: ['required', 'string', 'max:63', 'regex:/^[A-Za-z0-9_][A-Za-z0-9_.\\-]*$/'],
            username: ['required', 'string', 'max:63'],
            password: [store === null ? 'required' : 'nullable', 'string', 'max:200'],
        },
        {
            'host.regex': __('Use the database’s host name or IP address, like db.example.com.'),
            'database.regex': __('Use the database’s name, like defaultdb: letters, numbers, dots, dashes and underscores.'),
        },
    );

    const host = phpTrim(String(data.host), ' []\t\n').toLowerCase();
    if ((await hostResolver().resolve(host)).length === 0) {
        throw ValidationException.withMessages({ host: __('That host doesn’t resolve to a public address.') });
    }

    const port = Math.trunc(Number(data.port));
    const username = phpTrim(String(data.username));
    const password = filled(data.password ?? null) ? String(data.password) : null;
    const sameServer = store !== null && host === store.host && port === Math.trunc(Number(store.port)) && username === store.username;
    if (password === null && !sameServer) {
        throw ValidationException.withMessages({ password: __('Enter the password again when you change the host, port or user.') });
    }

    return {
        host,
        port,
        database: phpTrim(String(data.database)),
        username,
        password: password ?? String(store!.password),
    };
}
