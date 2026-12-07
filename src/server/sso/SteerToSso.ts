/**
 * App\Sso\SteerToSso (app/Sso/SteerToSso.php), a password sign-in step (Extensions
 * PASSWORD_SIGN_IN): the right password for an account on a domain whose workspace requires SSO
 * is turned away with where to sign in instead. A wrong password goes on to fail as usual, so
 * this says nothing about an account to someone who doesn't know its password.
 */
import { sql } from 'kysely';
import { Fortify } from '@/server/fortify/Fortify';
import type { LoginStep } from '@/server/fortify/login';
import { Hash } from '@/server/laravel/hash';
import { ValidationException } from '@/server/laravel/validation';
import { User } from '@/server/models/User';
import { SsoRequirement } from './SsoRequirement';

export const SteerToSso: LoginStep & { phpClass?: string } = async (req, next) => {
    const email = String(req.input(Fortify.username()) ?? '')
        .trim()
        .toLowerCase();
    const password: unknown = req.input('password');

    if (email !== '' && typeof password === 'string' && (await SsoRequirement.workspaceFor(email)) !== null) {
        const user = await User.query().whereRaw(sql`lower(email) = ${email}`).first();
        const workspace = await SsoRequirement.steer(user, email);

        if (user !== null && workspace !== null && (await Hash.check(password, String(user.password ?? '')))) {
            await SsoRequirement.flash(req, workspace, email);
            throw ValidationException.withMessages({ [Fortify.username()]: SsoRequirement.message(workspace) });
        }
    }
    return next(req);
};
SteerToSso.phpClass = 'App\\Sso\\SteerToSso';
