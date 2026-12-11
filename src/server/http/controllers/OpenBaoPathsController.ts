/**
 * App\Http\Controllers\OpenBaoPathsController: the paths a connected OpenBao lets app
 * settings point at. With none, anyone who can deploy can use any secret its sign-in can read.
 */
import { Gate } from '@/server/auth/gate';
import { __ } from '@/server/laravel/translator';
import { ValidationException } from '@/server/laravel/validation';
import { Activity } from '@/server/models/Activity';
import { Integration } from '@/server/models/Integration';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Audited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { SecretReferences } from '@/server/support/Integrations/OpenBao/SecretReferences';
import { WorkspaceIntegrations } from '@/server/support/Integrations/WorkspaceIntegrations';
import { back } from '../redirect';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    update: Audited,
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const integration = req.routeParameter<Integration>('integration');
    abortUnless(integration.workspace_id === workspace.id && integration.provider === 'openbao', 404);
    await Gate.authorize(WorkspaceIntegrations.SETTINGS, workspace);
    const data = await req.validate(
        {
            paths: ['present', 'array', 'max:' + SecretReferences.MAX_PATHS],
            'paths.*': ['nullable', 'string', 'max:200'],
        },
        {},
        { paths: __('allowed paths') },
    );

    const paths: string[] = [];
    // Saved before the mount was changed: kept as they are (they allow nothing), so the list can still be saved.
    const stale = SecretReferences.stalePaths(integration);
    for (const line of Object.values(data.paths as Record<string, unknown>)) {
        if (line === null || line === undefined || String(line).trim() === '') continue;
        const typed = String(line);
        if (stale.includes(SecretReferences.tidy(typed))) {
            paths.push(SecretReferences.tidy(typed));
            continue;
        }
        const path = SecretReferences.allowedPath(integration, typed);
        if (path === null) {
            throw ValidationException.withMessages({
                paths: __(':path isn’t a path in the mount :mount. Write it like :mount/apps, with no . or .. and no wildcards.', {
                    path: typed.trim(),
                    mount: String(integration.meta?.mount ?? ''),
                }),
            });
        }
        paths.push(path);
    }
    const unique = [...new Set(paths)];

    if (JSON.stringify(unique) === JSON.stringify(SecretReferences.allowedPaths(integration))) {
        AuditContext.nothingChanged();

        return back();
    }
    // Only the paths: what else is kept (the versions apps run with) may have changed since the account was loaded.
    await Integration.changeSettings(integration.id, (kept) => ({ ...(kept.settings ?? {}), paths: unique }));
    await Activity.record(workspace, 'integration.openbao_paths', integration.label, null, req.user<User>(), { paths: unique.join(', ') });

    return back();
};
