/**
 * App\Console\Commands\Concerns\TakesPassword (app/Console/Commands/Concerns/TakesPassword.php):
 * for a command that sets someone's password, read from standard input (or asked for at a
 * terminal), and held to the same rules as the panel's forms. PHP's trait is plain exports here.
 */
import type { CommandContext } from '@/server/console/Command';
import { Password, Validator } from '@/server/laravel/validation';
import type { PasswordInput } from '@/server/support/Console/PasswordInput';

/** The exit code when the password is refused, so a script can tell it from any other failure. */
export const PASSWORD_REFUSED = 2;

/** The password, or null once the reasons it was refused are printed. */
export async function password(cmd: CommandContext, input: PasswordInput): Promise<string | null> {
    const value = input.atTerminal() ? String((await cmd.secret('Password')) ?? '') : await input.read();

    // Long enough for any password manager; bcrypt only reads the first 72 bytes anyway.
    const validator = Validator.make({ password: value }, { password: ['required', 'string', 'max:128', Password.default()] });
    if (await validator.fails()) {
        for (const message of validator.errors().all()) cmd.error(message);

        return null;
    }

    return value;
}
