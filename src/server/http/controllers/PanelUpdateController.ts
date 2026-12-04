/**
 * App\Http\Controllers\PanelUpdateController (app/Http/Controllers/PanelUpdateController.php):
 * the self-hosted panel's own updates, for install admins.
 *
 *   show   GET  {workspace}/settings/panel-update         workspace.panel-update.show
 *   check  POST {workspace}/settings/panel-update/check   workspace.panel-update.check  #[NotAudited]
 *   store  POST {workspace}/settings/panel-update         workspace.panel-update.store  #[Audited]
 */
import { config } from '@/server/laravel/config';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Edition } from '@/server/support/Edition';
import { PanelUpdates } from '@/server/support/Updates/PanelUpdates';
import { Inertia } from '../inertia';
import { back } from '../redirect';
import { abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    check: NotAudited('Only asks GitHub for the newest release'),
    store: Audited,
};

function host(url: string): string {
    try {
        return new URL(url).hostname;
    } catch {
        return '';
    }
}

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    abortUnless(await Edition.installAdmin(req.user<User>(), workspace), 404);

    return json(await PanelUpdates.props());
};

export const check: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    abortUnless(await Edition.installAdmin(req.user<User>(), workspace), 404);

    const result = await PanelUpdates.check();
    const available = await PanelUpdates.available();
    Inertia.flash(
        'toast',
        !result.reached
            ? { type: 'warning', message: __('Couldn’t reach :host to check for updates.', { host: host(String(config('serveros.updates.feed_url') ?? '')) }) }
            : available !== null
              ? { type: 'success', message: __('ServerOS :version is out.', { version: available.version }) }
              : { type: 'success', message: __('ServerOS is up to date.') },
    );

    return back();
};

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>()!;
    abortUnless(await Edition.installAdmin(user, workspace), 404);

    let update;
    try {
        update = await PanelUpdates.request(workspace, user);
    } catch (e) {
        if (e instanceof Error && e.name === 'RuntimeException') throw ValidationException.withMessages({ update: e.message });
        throw e;
    }

    await Activity.record(workspace, 'panel.update', update.version, null, null, { from: update.from_version });
    Inertia.flash('toast', { type: 'success', message: __('Updating to :version. It starts within a minute.', { version: update.version }) });

    return back();
};
