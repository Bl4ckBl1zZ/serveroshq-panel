/**
 * Database\Factories\UserFactory (database/factories/UserFactory.php).
 *
 * The password is Hash::make('password') once per process (`static::$password ??=`).
 * Admins made without 2FA get it in afterMaking, like configure() in PHP; the 2FA
 * columns hold PHP-serialised encrypt() payloads, as Fortify writes them.
 */
import { Str } from '@/server/laravel/str';
import { now } from '@/server/laravel/clock';
import { encrypt } from '@/server/laravel/encrypter';
import { makeSync } from '@/server/laravel/hash';
import { User } from '@/server/models';
import { Factory, type Attributes } from './Factory';
import { fake, safeEmail, unique } from './faker';

let password: string | null = null;

function twoFactor(): Attributes {
    return {
        two_factor_secret: encrypt('secret'),
        two_factor_recovery_codes: encrypt(JSON.stringify(['recovery-code-1'])),
        two_factor_confirmed_at: now(),
    };
}

export class UserFactory extends Factory<User> {
    readonly model = User;

    definition(): Attributes {
        return {
            name: fake().person.fullName(),
            email: unique('safeEmail', safeEmail),
            email_verified_at: now(),
            password: (password ??= makeSync('password')),
            password_set_at: now(),
            remember_token: Str.random(10),
            two_factor_secret: null,
            two_factor_recovery_codes: null,
            two_factor_confirmed_at: null,
        };
    }

    override configure(): this {
        return this.afterMaking((user) => {
            if (user.is_admin && user.two_factor_confirmed_at == null) user.forceFill(twoFactor());
        });
    }

    unverified(): this {
        return this.state(() => ({ email_verified_at: null }));
    }

    admin(): this {
        return this.state(() => ({ is_admin: true }));
    }

    withTwoFactor(): this {
        return this.state(() => twoFactor());
    }

    withoutPassword(): this {
        return this.state(() => ({ password_set_at: null }));
    }
}
