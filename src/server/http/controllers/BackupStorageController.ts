/** App\Http\Controllers\BackupStorageController: backups in a connected storage account (Backblaze B2, Cloudflare R2), from its account page. */
import { Gate } from '@/server/auth/gate';
import { __ } from '@/server/laravel/translator';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { Integration } from '@/server/models/Integration';
import { IntegrationBucket } from '@/server/models/IntegrationBucket';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import type { Provider } from '@/server/support/Integrations/Provider';
import { BackupStorage } from '@/server/support/Integrations/Storage/BackupStorage';
import { storesBackups, type StoresBackups } from '@/server/support/Integrations/Storage/StoresBackups';
import { Inertia } from '../inertia';
import type { Request } from '../Request';
import { back } from '../redirect';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    store: Audited,
    retry: Audited,
    keys: Audited,
    update: Audited,
};

const machineIds = (value: unknown): number[] => (Array.isArray(value) ? value : value !== null && typeof value === 'object' ? Object.values(value) : []).map((id) => Math.trunc(Number(id)) || 0);

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    const provider = await providerFor(workspace, integration);
    const options = new Map(provider.bucketOptions().map((option) => [option.key, option]));
    const data = await req.validate(
        {
            name: ['nullable', 'string', 'max:60'],
            keep_days: ['nullable', 'integer', Rule.in(BackupStorage.KEEP_DAYS)],
            location: ['nullable', 'string', Rule.in((options.get('location')?.options ?? []).map((o) => o.value))],
            jurisdiction: ['nullable', 'string', Rule.in((options.get('jurisdiction')?.options ?? []).map((o) => o.value))],
            schedule: ['nullable', Rule.in(BackupStorage.SCHEDULES)],
            machines: ['array', 'max:500'],
            'machines.*': ['integer', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
        },
        {},
        { keep_days: __('how long to keep backups') },
    );

    const before = Math.trunc(Number((await IntegrationBucket.query().where('integration_id', integration.id).max('id')) ?? 0));
    let made;
    try {
        made = await BackupStorage.make().setUp(integration, provider, req.user<User>()!, {
            name: (data.name as string | null | undefined) ?? null,
            location: (data.location as string | null | undefined) ?? null,
            jurisdiction: (data.jurisdiction as string | null | undefined) ?? null,
            schedule: (data.schedule as string | null | undefined) ?? null,
            keep_days: data.keep_days !== null && data.keep_days !== undefined ? Math.trunc(Number(data.keep_days)) : null,
            machines: machineIds(data.machines ?? []),
        });
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        const bucket = await IntegrationBucket.query().where('integration_id', integration.id).where('id', '>', before).first();
        if (bucket !== null) {
            await record(req, workspace, integration, provider, bucket, 'integration.storage_setup', { ok: false });
        } else {
            AuditContext.nothingChanged();
        }

        throw ValidationException.withMessages({ storage: e.message });
    }

    const { bucket, warning } = made;
    await record(req, workspace, integration, provider, bucket, 'integration.storage_setup', {
        ok: bucket.state === IntegrationBucket.READY,
        keep_days: bucket.keep_days,
        machines: machineIds(data.machines ?? []).length,
    });
    toast(bucket, warning);

    return back();
};

export const retry: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    const bucket = req.routeParameter<IntegrationBucket>('bucket');
    const provider = await providerFor(workspace, integration, bucket);

    let warning: string | null;
    try {
        warning = await BackupStorage.make().finish(bucket, provider, req.user<User>()!);
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        await record(req, workspace, integration, provider, bucket, 'integration.storage_retry', { ok: false });

        throw ValidationException.withMessages({ storage: e.message });
    }
    await record(req, workspace, integration, provider, bucket, 'integration.storage_retry', { ok: bucket.state === IntegrationBucket.READY });
    toast(bucket, warning);

    return back();
};

export const keys: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    const bucket = req.routeParameter<IntegrationBucket>('bucket');
    const provider = await providerFor(workspace, integration, bucket);
    abortUnless(bucket.state === IntegrationBucket.NEEDS_KEYS, 409);
    const data = await req.validate(
        {
            access_key: ['required', 'string', 'min:16', 'max:128', 'regex:/^\\S+$/'],
            secret_key: ['required', 'string', 'min:16', 'max:128', 'regex:/^\\S+$/'],
        },
        {},
        { access_key: __('access key ID'), secret_key: __('secret access key') },
    );

    const problem = await BackupStorage.make().addKeys(bucket, provider, String(data.access_key).trim(), String(data.secret_key).trim(), req.user<User>()!);
    if (problem !== null) {
        AuditContext.nothingChanged();

        throw ValidationException.withMessages({ secret_key: problem });
    }
    await record(req, workspace, integration, provider, bucket, 'integration.storage_keys');
    toast(bucket, null);

    return back();
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    const bucket = req.routeParameter<IntegrationBucket>('bucket');
    const provider = await providerFor(workspace, integration, bucket);
    const data = await req.validate(
        {
            keep_days: ['nullable', 'integer', Rule.in(BackupStorage.KEEP_DAYS)],
            schedule: ['nullable', Rule.in(BackupStorage.SCHEDULES)],
            machines: ['array', 'max:500'],
            'machines.*': ['integer', Rule.exists('machines', 'id').where('workspace_id', workspace.id)],
        },
        {},
        { keep_days: __('how long to keep backups') },
    );
    const storage = BackupStorage.make();

    let kept: boolean;
    try {
        kept = req.has('keep_days') && (await storage.retention(bucket, provider, data.keep_days !== null && data.keep_days !== undefined ? Math.trunc(Number(data.keep_days)) : null));
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        AuditContext.nothingChanged();

        throw ValidationException.withMessages({ keep_days: e.message });
    }
    const moved =
        req.has('machines') && bucket.backup_destination_id !== null && (await bucket.related('destination')) !== null
            ? await storage.choose(bucket, machineIds(data.machines ?? []), String(data.schedule ?? 'daily'), req.user<User>()!)
            : 0;

    if (kept) {
        await record(req, workspace, integration, provider, bucket, 'integration.storage_retention', { keep_days: bucket.keep_days });
    } else if (moved === 0) {
        AuditContext.nothingChanged();
    }

    return back();
};

async function providerFor(workspace: Workspace, integration: Integration, bucket: IntegrationBucket | null = null): Promise<Provider & StoresBackups> {
    abortUnless(integration.workspace_id === workspace.id, 404);
    abortUnless(bucket === null || bucket.integration_id === integration.id, 404);
    await Gate.authorize('manageMachines', workspace);
    const provider = integration.integrationProvider();
    abortUnless(storesBackups(provider), 404);
    if (integration.status === Integration.FAILING) {
        throw ValidationException.withMessages({ storage: __(':provider stopped taking this key. Connect it again first.', { provider: provider.name() }) });
    }

    return provider as Provider & StoresBackups;
}

async function record(req: Request, workspace: Workspace, integration: Integration, provider: Provider, bucket: IntegrationBucket, action: string, meta: Record<string, unknown> = {}): Promise<void> {
    await Activity.record(workspace, action, bucket.bucket, null, req.user<User | null>(), { provider: provider.name(), account: integration.label, ...meta });
}

function toast(bucket: IntegrationBucket, warning: string | null): void {
    Inertia.flash(
        'toast',
        warning !== null
            ? { type: 'error', message: warning }
            : bucket.state === IntegrationBucket.NEEDS_KEYS
              ? { type: 'success', message: __('Made :bucket. Add an access key for it to finish.', { bucket: bucket.bucket }) }
              : { type: 'success', message: __('Backups go to :bucket now. A test upload went through.', { bucket: bucket.bucket }) },
    );
}
