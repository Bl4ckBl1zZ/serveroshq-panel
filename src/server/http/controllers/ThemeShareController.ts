/**
 * App\Http\Controllers\ThemeShareController (app/Http/Controllers/ThemeShareController.php): a
 * shared dashboard theme anyone with the link can see, and add to a workspace they run.
 *
 *   show    GET   themes/{token}         themes.show  (themes/Show)
 *   add     GET   themes/{token}/add     themes.add
 *   import  POST  themes/{token}/import  themes.import
 */
import { Gate } from '@/server/auth/gate';
import { ValidationException } from '@/server/laravel/validation';
import { InvalidArgumentException } from '@/server/models/exceptions';
import { ThemeShare } from '@/server/models/ThemeShare';
import type { User } from '@/server/models/User';
import { Workspace } from '@/server/models/Workspace';
import { Audited } from '@/server/support/Audit/AuditCoverage';
import { themeSharing } from '@/server/support/Theme/ThemeSharing';
import { ThemeTemplates } from '@/server/support/Theme/ThemeTemplates';
import { Inertia, inertia } from '../inertia';
import { redirect } from '../redirect';
import { abortIf } from '../responses';
import type { Handler } from '../types';

export const audit = { import: Audited };

/** Workspaces the person can change the theme of. */
async function manageable(user: User): Promise<{ slug: string; name: string }[]> {
    const out: { slug: string; name: string }[] = [];
    for (const workspace of await user.workspaces().orderBy('name').get()) {
        if (await Gate.forUser(user).allows('manageSettings', workspace)) out.push({ slug: workspace.slug, name: workspace.name });
    }
    return out;
}

export const show: Handler = async (req) => {
    const share = await ThemeShare.query().where('token', String(req.routeParameter('token'))).firstOrFail();
    const user = req.user<User>();

    return inertia('themes/Show', {
        theme: {
            name: share.name,
            css: share.css,
            url: share.url(),
            imports: share.imports,
            preview: {
                light: ThemeTemplates.variables(share.css, 'html:root'),
                dark: ThemeTemplates.variables(share.css, 'html.dark'),
            },
        },
        signedIn: user !== null,
        workspaces: user === null ? [] : await manageable(user),
    });
};

/** Sends people who weren't signed in back to the theme once they are. */
export const add: Handler = async (req) => {
    return redirect().route('themes.show', { token: String(req.routeParameter('token')) });
};

const importTheme: Handler = async (req) => {
    const share = await ThemeShare.query().where('token', String(req.routeParameter('token'))).firstOrFail();
    const data = await req.validate({ workspace: ['required', 'string', 'max:100'] });
    const workspace = await Workspace.query().where('slug', String(data.workspace)).first();
    abortIf(workspace === null || !(await Gate.allows('manageSettings', workspace)), 403);

    try {
        await themeSharing().import(share, workspace!, req.user<User>()!);
    } catch (e) {
        if (e instanceof InvalidArgumentException) throw ValidationException.withMessages({ workspace: e.message });
        throw e;
    }

    return Inertia.location(workspace!.url() + '/settings/theme');
};

// `import` is a reserved word: the route's method name maps to importTheme.
export { importTheme as import };
