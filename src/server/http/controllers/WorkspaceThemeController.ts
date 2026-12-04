/**
 * App\Http\Controllers\WorkspaceThemeController (app/Http/Controllers/WorkspaceThemeController.php):
 * Settings › Theme, a workspace's custom dashboard CSS.
 *
 *   show          GET     {workspace}/settings/theme                  workspace.settings.theme  (workspace/settings/Theme)
 *   destroy       DELETE  {workspace}/settings/theme                  workspace.settings.theme.destroy
 *   saveDraft     PUT     {workspace}/settings/theme/draft            workspace.settings.theme.draft
 *   discardDraft  DELETE  {workspace}/settings/theme/draft            workspace.settings.theme.draft.destroy
 *   storeImage    POST    {workspace}/settings/theme/images           workspace.settings.theme.images.store
 *   destroyImage  DELETE  {workspace}/settings/theme/images/{image}   workspace.settings.theme.images.destroy
 *   import        POST    {workspace}/settings/theme/import           workspace.settings.theme.import
 *   publish       POST    {workspace}/settings/theme/publish          workspace.settings.theme.publish
 *   storeShare    POST    {workspace}/settings/theme/shares           workspace.settings.theme.shares.store
 *   destroyShare  DELETE  {workspace}/settings/theme/shares/{share}   workspace.settings.theme.shares.destroy
 */
import { Gate } from '@/server/auth/gate';
import { ValidationException } from '@/server/laravel/validation';
import { InvalidArgumentException } from '@/server/models/exceptions';
import { ThemeShare } from '@/server/models/ThemeShare';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { Audited, NotAudited } from '@/server/support/Audit/AuditCoverage';
import { AuditContext } from '@/server/support/Audit/AuditContext';
import { DashboardTheme, dashboardTheme } from '@/server/support/Theme/DashboardTheme';
import { ThemeCss } from '@/server/support/Theme/ThemeCss';
import { ThemeSharing, themeSharing } from '@/server/support/Theme/ThemeSharing';
import { themeTemplates } from '@/server/support/Theme/ThemeTemplates';
import type { UploadedFile } from '../Request';
import { inertia } from '../inertia';
import { back } from '../redirect';
import { abortUnless } from '../responses';
import type { Handler } from '../types';

export const audit = {
    saveDraft: NotAudited('A draft only the person editing sees; publishing it is audited'),
    discardDraft: NotAudited('A draft only the person editing sees'),
    publish: Audited,
    destroy: Audited,
    storeImage: Audited,
    destroyImage: Audited,
    storeShare: Audited,
    destroyShare: Audited,
    import: Audited,
};

/** InvalidArgumentException from the theme becomes a validation error on `key`. */
async function asValidation<T>(key: string, work: () => Promise<T>): Promise<T> {
    try {
        return await work();
    } catch (e) {
        if (e instanceof InvalidArgumentException) throw ValidationException.withMessages({ [key]: e.message });
        throw e;
    }
}

export const show: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageSettings', workspace);
    const user = req.user<User>();
    const theme = dashboardTheme();

    const shares = await ThemeShare.query().where('workspace_id', workspace.id).latest().get();

    return inertia('workspace/settings/Theme', {
        workspace: await workspace.toPageProps(),
        css: theme.editing(workspace, user),
        publishedCss: workspace.theme_css ?? null,
        hasDraft: theme.draftOf(workspace, user) !== null,
        publishedAt: workspace.theme_published_at?.toIso8601String() ?? null,
        templates: themeTemplates().all(),
        maxBytes: ThemeCss.MAX_BYTES,
        images: theme.images(workspace),
        maxImages: DashboardTheme.MAX_IMAGES,
        shares: shares.map((share) => ({
            id: share.id,
            name: share.name,
            url: share.url(),
            imports: share.imports,
            createdAt: share.created_at?.toIso8601String() ?? null,
        })),
        sharedUrl: req.session().get('sharedUrl') ?? null,
    });
};

export const saveDraft: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageSettings', workspace);
    const data = await req.validate({ css: ['present', 'nullable', 'string', `max:${ThemeCss.MAX_BYTES}`] });

    await asValidation('css', () => dashboardTheme().saveDraft(workspace, req.user<User>()!, String(data.css ?? '')));

    return back();
};

export const discardDraft: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageSettings', workspace);
    await dashboardTheme().discardDraft(workspace, req.user<User>()!);

    return back();
};

export const publish: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageSettings', workspace);
    const data = await req.validate({ css: ['sometimes', 'nullable', 'string', `max:${ThemeCss.MAX_BYTES}`] });
    const user = req.user<User>()!;
    const theme = dashboardTheme();

    await asValidation('css', async () => {
        if ('css' in data) await theme.saveDraft(workspace, user, String(data.css ?? ''));
        if (!(await theme.publish(workspace, user))) AuditContext.nothingChanged();
    });

    return back();
};

export const destroy: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageSettings', workspace);
    if (!(await dashboardTheme().turnOff(workspace, req.user<User>()!))) AuditContext.nothingChanged();

    return back();
};

export const storeImage: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageSettings', workspace);
    const data = await req.validate({ image: ['required', 'file', `mimes:${DashboardTheme.IMAGE_TYPES.join(',')}`, 'max:5120'] });

    const image = await asValidation('image', () => dashboardTheme().addImage(workspace, req.user<User>()!, data.image as UploadedFile));

    return back().with('uploadedImage', image.url);
};

export const destroyImage: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageSettings', workspace);
    if (!(await dashboardTheme().removeImage(workspace, req.user<User>()!, String(req.routeParameter('image'))))) AuditContext.nothingChanged();

    return back();
};

export const storeShare: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageSettings', workspace);
    const data = await req.validate({
        name: ['required', 'string', 'max:80'],
        css: ['required', 'string', `max:${ThemeCss.MAX_BYTES}`],
    });

    const share = await asValidation('share', () => themeSharing().share(workspace, req.user<User>()!, String(data.name).trim(), String(data.css)));

    return back().with('sharedUrl', share.url());
};

export const destroyShare: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const share = req.routeParameter<ThemeShare>('share');
    await Gate.authorize('manageSettings', workspace);
    abortUnless(share.workspace_id === workspace.id, 404);
    await themeSharing().stop(share, req.user<User>()!);

    return back();
};

const importTheme: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    await Gate.authorize('manageSettings', workspace);
    const data = await req.validate({
        link: ['required_without:file', 'nullable', 'string', 'max:300'],
        file: ['required_without:link', 'nullable', 'file', `max:${Math.ceil(ThemeCss.MAX_BYTES / 1024)}`],
    });
    const user = req.user<User>()!;
    const file = (data.file ?? null) as UploadedFile | null;

    await asValidation(file !== null ? 'file' : 'link', async () => {
        if (file !== null) {
            await dashboardTheme().saveDraft(workspace, user, await file.text());
            AuditContext.nothingChanged();
        } else {
            const share = await ThemeSharing.find(String(data.link));
            if (share === null) {
                throw ValidationException.withMessages({ link: 'That link doesn’t lead to a shared theme. It may have stopped being shared.' });
            }
            await themeSharing().import(share, workspace, user);
        }
    });

    return back();
};

// `import` is a reserved word: the route's method name maps to importTheme.
export { importTheme as import };
