/**
 * App\Actions\Workspaces\CreateWorkspace (app/Actions/Workspaces/CreateWorkspace.php):
 * a new workspace with its owner as the first member, on a trial on cloud.
 *
 *   const workspace = await createWorkspace().create(user);              // slug from the name
 *   await createWorkspace().create(user, 'northwind', 'Northwind');
 */
import { Auth } from '@/server/auth';
import { scoped } from '@/server/context';
import { Event } from '@/server/events';
import { WorkspaceCreated } from '@/server/events/WorkspaceCreated';
import type { Request } from '@/server/http/Request';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { blank } from '@/server/laravel/validation/support';
import { Activity } from '@/server/models/Activity';
import { trialCards } from '@/server/models/seams';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { Edition } from '@/server/support/Edition';
import { WorkspaceSlugs, workspaceSlugs } from '@/server/support/WorkspaceSlugs';

export class CreateWorkspace {
    static phpClass = 'App\\Actions\\Workspaces\\CreateWorkspace';

    constructor(private readonly slugs: WorkspaceSlugs = workspaceSlugs()) {}

    async create(owner: User, slug: string | null = null, name: string | null = null): Promise<Workspace> {
        const theSlug = !blank(slug) ? String(slug) : await this.slugs.generate(name ?? owner.name, owner.email);
        const trial = CreateWorkspace.getsTrial(owner);

        const workspace = new Workspace({
            name: name ?? Str.headline(theSlug),
            slug: theSlug,
            trial_ends_at: trial ? now().addDays(Workspace.TRIAL_DAYS) : null,
        });
        const actor = Auth.user<User>();
        const selfMade = actor === null || actor.getKey() === owner.id;
        const first = Edition.selfHosted() ? await Workspace.query().where('owner_id', owner.id).doesntExist() : trial;
        workspace.onboarded_at = first && selfMade ? null : now();
        if (trial && selfMade) {
            await trialCards().assign(owner, workspace);
        }
        workspace.owner().associate(owner);
        await workspace.save();

        if (trial) {
            owner.forceFill({ trial_used_at: now() });
            await owner.saveQuietly();
        }

        await workspace.members().attach(owner, { role: 'owner' });
        if ((scoped<Request>('request')?.user() ?? null) === null || AuditContext.isRequestUser(owner)) {
            await Activity.record(workspace, 'workspace.create', workspace.name, null, owner);
        } else {
            await Activity.system(workspace, 'workspace.create', workspace.name);
        }

        await Event.dispatch(new WorkspaceCreated(workspace as unknown as Workspace & Record<string, unknown>, owner as unknown as User & Record<string, unknown>));

        return workspace.refresh();
    }

    static getsTrial(owner: User): boolean {
        return owner.trial_used_at == null && !Edition.selfHosted();
    }
}

/** app(CreateWorkspace::class). */
export function createWorkspace(): CreateWorkspace {
    return new CreateWorkspace();
}
