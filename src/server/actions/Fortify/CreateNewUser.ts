/**
 * App\Actions\Fortify\CreateNewUser (app/Actions/Fortify/CreateNewUser.php): Fortify's
 * CreatesNewUsers. Validates the sign-up, checks the network's hourly limit, who may
 * sign up (SignUps) and Turnstile, then makes the user and their first workspace.
 * On a self-hosted panel with no setup code pending, the first account becomes the
 * owner (email confirmed), under a lock so two first sign-ups can't both be it.
 */
import { scoped } from '@/server/context';
import { transaction } from '@/server/db';
import type { Request } from '@/server/http/Request';
import { Cache } from '@/server/laravel/cache';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { RateLimiter } from '@/server/laravel/rateLimiter';
import { validate, ValidationException } from '@/server/laravel/validation';
import { phpTrim } from '@/server/laravel/validation/support';
import { MarketingEmails } from '@/server/mail/MarketingEmails';
import { User } from '@/server/models/User';
import { passwordRules } from '@/server/concerns/PasswordValidationRules';
import { profileRules } from '@/server/concerns/ProfileValidationRules';
import { SignUps } from '@/server/support/Auth/SignUps';
import { turnstile } from '@/server/support/Auth/Turnstile';
import { Edition } from '@/server/support/Edition';
import { extensions } from '@/server/support/Extensions/Extensions';
import { setupCode } from '@/server/support/Install/SetupCode';
import { TeamPush } from '@/server/support/TeamPush';
import { workspaceSlugs, type WorkspaceSlugs } from '@/server/support/WorkspaceSlugs';
import { CreateWorkspace } from '@/server/actions/Workspaces/CreateWorkspace';

type Input = Record<string, unknown>;

function request(): Request {
    const req = scoped<Request>('request');
    if (!req) throw new Error('CreateNewUser needs the current request.');
    return req;
}

/** PHP 8 strtolower(): ASCII only. */
function asciiLower(value: string): string {
    return value.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** filter_var($value, FILTER_VALIDATE_BOOLEAN). */
function ticked(value: unknown): boolean {
    return value === true || value === 1 || (typeof value === 'string' && ['1', 'true', 'on', 'yes'].includes(value.trim().toLowerCase()));
}

export class CreateNewUser {
    static phpClass = 'App\\Actions\\Fortify\\CreateNewUser';

    static readonly SIGNUPS_PER_HOUR = 3;
    static readonly FIRST_OWNER_LOCK = 'self-hosted:first-owner';

    constructor(
        private readonly slugs: WorkspaceSlugs = workspaceSlugs(),
        private readonly createWorkspace: CreateWorkspace = new CreateWorkspace(),
    ) {}

    async create(input: Input): Promise<User> {
        const req = request();
        const limit = 'signups:' + req.ip();
        if (await RateLimiter.tooManyAttempts(limit, CreateNewUser.SIGNUPS_PER_HOUR)) {
            throw ValidationException.withMessages({
                email: 'Too many accounts have been made from your network in the last hour. Try again later, or email ' + String(config('mail.support.address') ?? '') + '.',
            });
        }

        input = { ...input };
        if (input.workspace !== null && input.workspace !== undefined) {
            input.workspace = phpTrim(asciiLower(phpTrim(String(input.workspace))), '-');
        }

        await validate(input, {
            ...profileRules(),
            password: passwordRules(),
            workspace: ['nullable', ...this.slugs.rules()],
        });

        if (!(await SignUps.allows(String(input.email)))) {
            throw ValidationException.withMessages({ email: SignUps.CLOSED });
        }

        const token = input['cf-turnstile-response'] ?? null;
        if (!(await turnstile().passes(typeof token === 'string' ? token : null, req.ip()))) {
            throw ValidationException.withMessages({
                turnstile: 'We couldn’t check you’re a person. Try again in a moment.',
            });
        }

        await RateLimiter.hit(limit, 3600);

        if (Edition.selfHosted() && !setupCode().pending() && (await User.query().doesntExist())) {
            return Cache.lock(CreateNewUser.FIRST_OWNER_LOCK, 30).block(15, async () => this.createUser(input, await User.query().doesntExist()));
        }

        return this.createUser(input, false);
    }

    private async createUser(input: Input, owner: boolean): Promise<User> {
        return transaction(async () => {
            const user = await User.create({
                name: input.name,
                email: input.email,
                password: input.password,
            });
            user.forceFill({
                password_set_at: now(),
                dashboard_design: User.NEW_ACCOUNT_DASHBOARD,
                ...(owner ? { email_verified_at: now() } : {}),
            });
            await user.save();

            if (MarketingEmails.offered() && ticked(input.marketing_emails)) await MarketingEmails.set(user, true, 'signup');

            const ext = extensions();
            await ext.signedUp(request(), user);

            await this.createWorkspace.create(user, (input.workspace as string | null | undefined) ?? null);

            const from = await ext.signUpSource(user);
            await TeamPush.send('New signup', 'A new user signed up' + (from !== null ? ` from ${from}` : ''), TeamPush.admin('admin.users'), 'wave');

            return user;
        });
    }
}

/** app(CreatesNewUsers::class). */
export function createNewUser(): CreateNewUser {
    return new CreateNewUser();
}
