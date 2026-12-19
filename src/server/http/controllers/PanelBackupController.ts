/**
 * App\Http\Controllers\PanelBackupController (app/Http/Controllers/PanelBackupController.php):
 * when a Docker install backs itself up, from Settings › General.
 *
 *   update  PUT {workspace}/settings/panel-backups  workspace.panel-backups.update  #[Audited]
 */
import { config } from '@/server/laravel/config';
import { __ } from '@/server/laravel/translator';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { Edition } from '@/server/support/Edition';
import { PanelBackupCipher } from '@/server/support/Updates/PanelBackupCipher';
import { PanelBackups } from '@/server/support/Updates/PanelBackups';
import { Inertia } from '../inertia';
import { back } from '../redirect';
import type { Request } from '../Request';
import { abortUnless, json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = { update: Audited, key: Audited, confirmKey: Audited };

export async function visible(req: Request, workspace: Workspace): Promise<boolean> {
    return Boolean(config('serveros.install.docker')) && (await Edition.installAdmin(req.user<User>(), workspace));
}

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    abortUnless(await visible(req, workspace), 404);

    const validated = await req.validate(
        {
            frequency: ['required', Rule.in(['daily', 'weekly'])],
            time: ['required', 'string', 'regex:/^([01]\\d|2[0-3]):[0-5]\\d$/'],
            weekday: ['nullable', 'required_if:frequency,weekly', 'integer', 'between:0,6'],
            keep: ['required', 'integer', 'between:1,365'],
        },
        { 'time.regex': __('Enter a time like 03:17.') },
    );

    const before = await PanelBackups.settings();
    await PanelBackups.save(validated as { frequency: string; time: string; weekday?: number | null; keep: number });
    const after = await PanelBackups.settings();

    if (JSON.stringify(before) !== JSON.stringify(after)) {
        await Activity.record(workspace, 'panel.backups', 'ServerOS', null, null, { from: before, to: after });
    } else {
        AuditContext.nothingChanged();
    }
    Inertia.flash('toast', { type: 'success', message: __('Backup schedule saved.') });

    return back();
};

export const key: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    abortUnless(await visible(req, workspace), 404);
    const made = await PanelBackupCipher.makeKey();
    await PanelBackups.savePendingKey(made.public);
    const fingerprint = PanelBackupCipher.fingerprint(made.public);
    await Activity.record(workspace, 'panel.backup_key_made', 'ServerOS', null, null, { key: fingerprint });
    return json({ key: made.key, fingerprint }, 200, { 'Cache-Control': 'no-store' });
};

export const confirmKey: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    // A failed form validation would flash the recovery key into the session.
    abortUnless(req.expectsJson() && await visible(req, workspace), 404);
    const data = await req.validate({ key: ['required', 'string', 'max:200'] });
    const offsite = await PanelBackups.offsite();
    if (!offsite.pending_key) throw ValidationException.withMessages({ key: __('There’s no new key to confirm. Make one first.') });
    const value = await PanelBackupCipher.publicKeyOf(String(data.key)).catch(() => null);
    if (!value || value !== offsite.pending_key || !(await PanelBackups.confirmKey(value))) {
        throw ValidationException.withMessages({ key: __('That isn’t the key that was just made. Paste the one shown when you made it.') });
    }
    const fingerprint = PanelBackupCipher.fingerprint(value);
    await Activity.record(workspace, 'panel.backup_key', 'ServerOS', null, null, { key: fingerprint, replaced: offsite.public_key !== null });
    return json({ fingerprint }, 200, { 'Cache-Control': 'no-store' });
};

export const PanelBackupController = { visible, update, key, confirmKey };
