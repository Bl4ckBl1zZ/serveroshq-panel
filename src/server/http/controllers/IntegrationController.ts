/**
 * App\Http\Controllers\IntegrationController (app/Http/Controllers/IntegrationController.php):
 * the Integrations page.
 *
 *   index  GET  {workspace}/integrations  workspace.integrations  (workspace/Integrations)
 */
import { Gate } from '@/server/auth/gate';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import type { ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { IntegrationCatalogue } from '@/server/support/Integrations/IntegrationCatalogue';
import { WorkspaceIntegrations } from '@/server/support/Integrations/WorkspaceIntegrations';
import { AlertKinds } from '@/server/support/Monitors/AlertKinds';
import { inertia } from '../inertia';
import type { Handler } from '../types';

export const audit: ControllerAudit = {};

export const index: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const user = req.user<User>()!;
    const alerts = await Gate.allows(WorkspaceIntegrations.MACHINES, workspace);

    return inertia('workspace/Integrations', {
        workspace: await workspace.toPageProps(),
        categories: IntegrationCatalogue.categories(),
        ...(await new WorkspaceIntegrations().props(workspace, user)),
        alerts: alerts ? await AlertKinds.props(workspace, true) : null,
    });
};
