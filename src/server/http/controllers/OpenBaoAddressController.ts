import { Gate } from '@/server/auth/gate';
import { transaction } from '@/server/db';
import { now } from '@/server/laravel/clock';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { Integration } from '@/server/models/Integration';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { IntegrationFailed } from '@/server/support/Integrations/IntegrationFailed';
import { OpenBaoClient } from '@/server/support/Integrations/OpenBao/OpenBaoClient';
import { OpenBaoProvider } from '@/server/support/Integrations/OpenBao/OpenBaoProvider';
import { PinnedAddress } from '@/server/support/Integrations/PinnedAddress';
import { WorkspaceIntegrations } from '@/server/support/Integrations/WorkspaceIntegrations';
import { back } from '../redirect';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { update: Audited };

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    abortUnless(integration.workspace_id === workspace.id && integration.provider === 'openbao', 404);
    await Gate.authorize(WorkspaceIntegrations.SETTINGS, workspace);
    abortUnless(OpenBaoProvider.plainHttp(integration), 404);

    const provider = integration.integrationProvider();
    const fields = Object.fromEntries(provider.fields().map((field) => [field.key, field]));
    const data = await req.validate({ url: fields.url.rules, secret: fields.secret.rules }, {}, { url: fields.url.label.toLowerCase(), secret: fields.secret.label.toLowerCase() });
    const address = OpenBaoClient.normalise(String(data.url)) ?? '';
    if (!/^https:\/\/[A-Za-z0-9.\[\]:-]+$/.test(address)) {
        throw ValidationException.withMessages({ url: address.startsWith('http://') ? __(OpenBaoClient.HTTPS_ONLY) : __('Use OpenBao’s own https address, with no path after the host, like https://bao.example.com:8200.') });
    }

    // The address can be another host. Never send the saved secret to it.
    const credentials = { ...integration.credentials, url: address, secret: String(data.secret).trim() };
    let account;
    try {
        account = await provider.verify(credentials);
    } catch (e) {
        if (!(e instanceof IntegrationFailed)) throw e;
        // The remote error body could echo the secret.
        throw ValidationException.withMessages(e.refusedCredentials() || e.field === 'secret'
            ? { secret: __('OpenBao at that address didn’t take this secret ID or token for the account. Check it’s copied in full, hasn’t expired and isn’t a root token.') }
            : { url: __('That address didn’t answer as the same OpenBao, unsealed, with a certificate from a public authority and this account’s mount, namespace and AppRole path. Check it, then try again.') });
    }
    if (Number(integration.meta?.kv ?? 2) !== account.meta.kv) {
        throw ValidationException.withMessages({ url: __(':mount there is key-value version :version, and this account’s settings are written for the other version. Connect it as a new account instead.', {
            mount: String(integration.meta?.mount), version: String(account.meta.kv),
        }) });
    }
    Object.assign(credentials, account.credentials);
    const fingerprint = Integration.fingerprintOf('openbao', credentials);
    const from = String(integration.meta?.address ?? integration.credential('url'));
    await transaction(async () => {
        const fresh = await Integration.query().lockForUpdate().find(integration.id);
        if (!fresh || fresh.fingerprint !== integration.fingerprint || !OpenBaoProvider.plainHttp(fresh)) {
            throw ValidationException.withMessages({ url: __('That isn’t there any more. Reload the page and try again.') });
        }
        if (await workspace.integrations().where('provider', 'openbao').where('fingerprint', fingerprint).where('id', '!=', fresh.id).exists()) {
            throw ValidationException.withMessages({ url: __('That OpenBao is connected already as another account. Disconnect one of them.') });
        }
        const settings = { ...fresh.settings };
        // The new address can have a different version history.
        delete settings.apps;
        const rename = fresh.label === PinnedAddress.host(from) && !(await workspace.integrations().where('provider', 'openbao').where('label', account.label).exists());
        await fresh.forceFill({
            label: rename ? account.label : fresh.label,
            credentials,
            fingerprint,
            meta: { ...fresh.meta, ...account.meta },
            settings: Object.keys(settings).length ? settings : null,
            status: Integration.CONNECTED,
            last_checked_at: now(),
            last_error: null,
        }).save();
        await Activity.record(workspace, 'integration.openbao_address', fresh.label, null, req.user<User>(), { from, to: account.meta.address });
    });

    return back();
};
