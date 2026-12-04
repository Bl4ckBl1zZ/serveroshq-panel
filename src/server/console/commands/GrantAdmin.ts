/** app/Console/Commands/GrantAdmin.php: `admin:grant {email} {--revoke}`. */
import { Command, type CommandContext } from '@/server/console/Command';
import { sql } from 'kysely';
import { User } from '@/server/models/User';

export const signature = 'admin:grant {email : The account to make an admin} {--revoke : Take admin away instead}';

export const description = 'Let someone open the ServerOS admin pages (or stop them)';

export async function handle(cmd: CommandContext): Promise<number> {
    const raw = cmd.argument('email');
    const email = (typeof raw === 'string' ? raw : '').trim().toLowerCase();
    const user = await User.query().whereRaw(sql`lower(email) = ${email}`).orderBy('id').first();
    if (user === null) {
        cmd.error(`No account uses ${email}. They need to sign up first.`);
        return Command.FAILURE;
    }

    const admin = !cmd.option('revoke');
    await user.forceFill({ is_admin: admin }).save();

    if (!admin) {
        cmd.info(`${user.email} is no longer an admin.`);
    } else if (user.email_verified_at == null) {
        cmd.warn(`${user.email} is an admin, but can't open /admin until their email is verified.`);
    } else if (user.two_factor_confirmed_at == null) {
        cmd.warn(`${user.email} is an admin, but can't open /admin until they turn on two-factor.`);
    } else {
        cmd.info(`${user.email} is an admin.`);
    }

    return Command.SUCCESS;
}
