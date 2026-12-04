/**
 * routes/web.php: `GET /` (home): Edition::home($request). Signed in: the dashboard; an install
 * with no accounts yet: creating the first; otherwise signing in.
 */
import { User } from '@/server/models/User';
import { redirect } from '../redirect';
import type { Handler } from '../types';

export const routeKey = 'home';

export const handler: Handler = async (req) => {
    if (req.user() !== null && req.user() !== undefined) return redirect().route('dashboard');
    if (await User.query().doesntExist()) return redirect().route('register');
    return redirect().route('login');
};
