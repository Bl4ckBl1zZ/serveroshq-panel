/**
 * App\Http\Controllers\WorkspaceOnboardingController (app/Http/Controllers/WorkspaceOnboardingController.php).
 *
 *   dismiss  POST    {workspace}/onboarding/dismiss  workspace.onboarding.dismiss  #[NotAudited]
 *   resume   DELETE  {workspace}/onboarding/dismiss  workspace.onboarding.resume   #[NotAudited]
 */
import { now } from '@/server/laravel/clock';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { back } from '../redirect';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    dismiss: NotAudited('Personal: hides the setup guide'),
    resume: NotAudited('Personal: shows the setup guide again'),
};

export const dismiss: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await workspace.members().updateExistingPivot((req.user<User>() as User).id, { onboarding_dismissed_at: now() });

    return back();
};

export const resume: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await workspace.members().updateExistingPivot((req.user<User>() as User).id, { onboarding_dismissed_at: null });

    return back();
};
