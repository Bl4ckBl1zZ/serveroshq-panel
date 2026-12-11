/** app/Console/Commands/SetUserPassword.php: `user:password {email}`, a password read from standard input. */
import { sql } from 'kysely';
import { Command, type CommandContext } from '@/server/console/Command';
import { password, PASSWORD_REFUSED } from '@/server/console/commands/Concerns/TakesPassword';
import { now } from '@/server/laravel/clock';
import { AccountEvent } from '@/server/models/AccountEvent';
import { User } from '@/server/models/User';
import { PasswordInput } from '@/server/support/Console/PasswordInput';

export const signature = 'user:password {email : The account to set the password of}';

export const description = 'Set someone’s password, read from standard input, and sign them out everywhere';

export async function handle(cmd: CommandContext): Promise<number> {
    const raw = cmd.argument('email');
    const email = (typeof raw === 'string' ? raw : '').trim().toLowerCase();
    const user = await User.query().whereRaw(sql`lower(email) = ${email}`).orderBy('id').first();
    if (user === null) {
        cmd.error(`No account uses ${email}.`);

        return Command.FAILURE;
    }

    const secret = await password(cmd, PasswordInput.make());
    if (secret === null) return PASSWORD_REFUSED;

    await user.forceFill({ password: secret, password_set_at: now() }).save();
    await AccountEvent.record(user, 'password.command');
    // Whoever was signed in with the old one is asked for the new one.
    await user.signOutEverywhere();

    cmd.info(`${user.email} has a new password, and is signed out everywhere.`);

    return Command.SUCCESS;
}
