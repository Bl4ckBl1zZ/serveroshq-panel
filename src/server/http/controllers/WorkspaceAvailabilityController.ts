/**
 * App\Http\Controllers\WorkspaceAvailabilityController (`workspaces.availability`): the
 * sign-up form's live check of a workspace name, with free alternatives when it's taken.
 */
import { json } from '@/server/http/responses';
import type { Handler } from '@/server/http/types';
import { phpTrim } from '@/server/laravel/validation/support';
import { workspaceSlugs } from '@/server/support/WorkspaceSlugs';

export const __invoke: Handler = async (req) => {
    await req.validate({
        slug: ['required', 'string', 'max:255'],
    });

    const slugs = workspaceSlugs();
    // strtolower(trim(...)): ASCII only.
    const slug = phpTrim(req.string('slug')).replace(/[A-Z]/g, (c) => c.toLowerCase());
    const problem = await slugs.problemWith(slug);

    return json({
        slug,
        available: problem === null,
        message: problem,
        suggestions: problem === null ? [] : await slugs.suggest(slug),
    });
};
