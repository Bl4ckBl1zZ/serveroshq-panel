/**
 * Illuminate\View\Middleware\ShareErrorsFromSession: shares `$errors` with Blade
 * views. There are no Blade views here; the session's `errors` bag stays
 * readable through `req.session().get('errors')` and HandleInertiaRequests
 * turns it into the `errors` prop. So this is intentionally a pass-through.
 */
import type { Middleware } from '../../types';

export const shareErrorsFromSession: Middleware = (req, next) => next(req);
