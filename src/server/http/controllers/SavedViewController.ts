/**
 * App\Http\Controllers\SavedViewController (app/Http/Controllers/SavedViewController.php):
 * your own saved views of a list.
 *
 *   store      POST    {workspace}/saved-views                        workspace.saved-views.store
 *   update     PATCH   {workspace}/saved-views/{savedView}            workspace.saved-views.update
 *   destroy    DELETE  {workspace}/saved-views/{savedView}            workspace.saved-views.destroy
 *   duplicate  POST    {workspace}/saved-views/{savedView}/duplicate  workspace.saved-views.duplicate
 */
import { Str } from '@/server/laravel/str';
import { __ } from '@/server/laravel/translator';
import { Rule, ValidationException } from '@/server/laravel/validation';
import { SavedView } from '@/server/models/SavedView';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { NotAudited } from '@/server/support/Audit/AuditCoverage';
import { SavedViews } from '@/server/support/SavedViews/SavedViews';
import { back, redirect } from '../redirect';
import { abortUnless } from '../responses';
import type { Request } from '../Request';
import type { Handler } from '../types';

const PERSONAL = 'Personal: your own saved views of a list';

export const audit = {
    store: NotAudited(PERSONAL),
    update: NotAudited(PERSONAL),
    duplicate: NotAudited(PERSONAL),
    destroy: NotAudited(PERSONAL),
};

function user(req: Request): User {
    return req.user<User>() as User;
}

function owned(req: Request, workspace: Workspace, view: SavedView): void {
    abortUnless(view.workspace_id === workspace.id && view.user_id === user(req).id, 404);
}

async function roomFor(workspace: Workspace, owner: User, page: string): Promise<void> {
    if ((await SavedView.query().scope('ownedBy', workspace, owner, page).count()) >= SavedView.MAX_PER_PAGE) {
        throw ValidationException.withMessages({ name: __('You can keep up to :count views here. Delete one to add another.', { count: SavedView.MAX_PER_PAGE }) as string });
    }
}

export const store: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const page = String((await req.validate({ page: ['required', 'string', Rule.in(SavedViews.pages())] })).page);
    const data = await req.validate({ name: ['required', 'string', `max:${SavedViews.NAME_MAX}`], ...SavedViews.rules(workspace, page) });
    const owner = user(req);
    await roomFor(workspace, owner, page);

    const max = await SavedView.query().scope('ownedBy', workspace, owner, page).max('position');
    const view = await SavedView.query().create({
        workspace_id: workspace.id,
        user_id: owner.id,
        page,
        name: String(data.name).trim(),
        filters: SavedViews.normalize(page, (data.filters ?? {}) as Record<string, unknown>),
        position: Math.trunc(Number(max ?? 0)) + 1,
    });

    return redirect(SavedViews.url(workspace, view));
};

export const update: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const savedView = req.routeParameter<SavedView>('savedView');
    owned(req, workspace, savedView);
    const data = await req.validate({
        name: ['sometimes', 'required', 'string', `max:${SavedViews.NAME_MAX}`],
        ...SavedViews.rules(workspace, savedView.page, false),
    });

    if ('name' in data) savedView.name = String(data.name).trim();
    if ('filters' in data) savedView.filters = SavedViews.normalize(savedView.page, (data.filters ?? {}) as Record<string, unknown>);
    await savedView.save();

    return back();
};

export const duplicate: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const savedView = req.routeParameter<SavedView>('savedView');
    owned(req, workspace, savedView);
    const owner = user(req);
    await roomFor(workspace, owner, savedView.page);

    await SavedView.query().scope('ownedBy', workspace, owner, savedView.page).where('position', '>', savedView.position).increment('position');
    const copy = savedView.replicate();
    copy.name = Str.limit(__(':name copy', { name: savedView.name }) as string, SavedViews.NAME_MAX, '');
    copy.position = savedView.position + 1;
    await copy.save();

    return redirect(SavedViews.url(workspace, copy));
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const savedView = req.routeParameter<SavedView>('savedView');
    owned(req, workspace, savedView);
    await savedView.delete();

    return back();
};
