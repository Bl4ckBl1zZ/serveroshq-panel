/**
 * app/Console/Commands/InstallOwner.php: `install:owner`, a self-hosted install set up
 * without the web installer: its owner and their first workspace, the password read from
 * standard input.
 */
import { CreateNewUser } from '@/server/actions/Fortify/CreateNewUser';
import { CreateWorkspace } from '@/server/actions/Workspaces/CreateWorkspace';
import { Command, type CommandContext } from '@/server/console/Command';
import { password, PASSWORD_REFUSED } from '@/server/console/commands/Concerns/TakesPassword';
import { profileRules } from '@/server/concerns/ProfileValidationRules';
import { transaction } from '@/server/db';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { Validator } from '@/server/laravel/validation';
import { User } from '@/server/models/User';
import { PasswordInput } from '@/server/support/Console/PasswordInput';
import { Edition } from '@/server/support/Edition';
import { Installer } from '@/server/support/Install/Installer';
import { workspaceSlugs } from '@/server/support/WorkspaceSlugs';

/** The exit code when the install has its owner already, so running it twice is safe to script. */
export const ALREADY_SET_UP = 3;

export const signature = `install:owner
        {--email= : The owner’s email address, which they sign in with}
        {--name= : The owner’s name}
        {--workspace= : What to call their first workspace (their name, when left out)}`;

export const description = 'Set up a self-hosted install without the web installer: its owner and their first workspace, the password read from standard input';

export async function handle(cmd: CommandContext): Promise<number> {
    if (!Edition.selfHosted()) {
        cmd.error('Only a self-hosted install is set up this way.');

        return Command.FAILURE;
    }

    const installer = Installer.make();
    if ((await installer.isSetUp()) || (await User.query().exists())) {
        cmd.error('This install is set up already. Change a password with: ' + artisan() + ' user:password <email>');

        return ALREADY_SET_UP;
    }

    const email = cmd.option('email');
    const name = cmd.option('name');
    const workspace = cmd.option('workspace');
    const validator = Validator.make(
        {
            email: typeof email === 'string' ? email.trim().toLowerCase() : null,
            name: typeof name === 'string' ? name.trim() : null,
            workspace: typeof workspace === 'string' && workspace.trim() !== '' ? workspace.trim() : null,
        },
        { ...profileRules(), workspace: ['nullable', 'string', 'max:64'] },
        {},
        { workspace: 'workspace name' },
    );
    if (await validator.fails()) {
        for (const message of validator.errors().all()) cmd.error(message);
        cmd.line('Give both: ' + artisan() + ' install:owner --email=you@example.com --name="Your Name"');

        return Command.FAILURE;
    }

    const secret = await password(cmd, PasswordInput.make());
    if (secret === null) return PASSWORD_REFUSED;

    const owner = (await validator.validated()) as { email: string; name: string; workspace: string | null };
    installer.ensureAppKey();

    // The same lock as the first sign-up, so the two can't both make an owner.
    const user = await Cache.lock(CreateNewUser.FIRST_OWNER_LOCK, 30).block(15, () =>
        transaction(async (): Promise<User | null> => {
            if (await User.query().exists()) return null;

            const created = await User.create({ name: owner.name, email: owner.email, password: secret });
            await created.forceFill({ email_verified_at: now(), password_set_at: now(), dashboard_design: User.NEW_ACCOUNT_DASHBOARD }).save();
            await new CreateWorkspace().create(
                created,
                owner.workspace === null ? null : await workspaceSlugs().generate(owner.workspace, owner.email),
                owner.workspace,
            );

            return created;
        }),
    );
    if (user === null) {
        cmd.error('This install is set up already. Change a password with: ' + artisan() + ' user:password <email>');

        return ALREADY_SET_UP;
    }

    await installer.markSetUp();
    // Workers started before now still think the install isn't set up.
    try {
        await cmd.callSilently('queue:restart');
    } catch {
        // rescue(..., report: false)
    }

    cmd.info(`${user.email} owns this install. Sign in at ` + String(config('app.url') ?? '').replace(/\/+$/, '') + '/login');

    return Command.SUCCESS;
}

function artisan(): string {
    return Installer.docker() ? 'serveros-panel artisan' : 'npm run artisan --';
}
