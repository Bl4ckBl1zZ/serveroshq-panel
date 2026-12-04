/** routes/web.php: `GET {workspace}/settings` (workspace.settings): to_route('workspace.settings.general', $workspace->slug). */
import type { Workspace } from '@/server/models/Workspace';
import { toRoute } from '../redirect';
import type { Handler } from '../types';

export const routeKey = 'workspace.settings';

export const handler: Handler = async (req) => toRoute('workspace.settings.general', { workspace: req.routeParameter<Workspace>('workspace').slug });
