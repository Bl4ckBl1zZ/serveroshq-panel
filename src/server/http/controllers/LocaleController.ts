/**
 * App\Http\Controllers\LocaleController: POST /locale (locale.update).
 * Saves the language on the account (when signed in) and in a forever cookie.
 */
import { config } from '@/server/laravel/config';
import { Rule } from '@/server/laravel/validation';
import type { User } from '@/server/models/User';
import { Cookie } from '../cookies';
import { LOCALE_COOKIE } from '../middleware/app/SetLocale';
import { back } from '../redirect';
import type { Handler } from '../types';

export const update: Handler = async (req) => {
    const { locale } = await req.validate({
        locale: ['required', 'string', Rule.in(Object.keys(config<Record<string, string>>('app.locales')))],
    });

    const user = req.user<User>();
    if (user) await user.forceFill({ locale }).save();

    Cookie.queue(Cookie.forever(LOCALE_COOKIE, String(locale), { domain: config<string | null>('session.domain') }));

    return back();
};
