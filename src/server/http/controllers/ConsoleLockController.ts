/**
 * App\Http\Controllers\ConsoleLockController: the console unlocks for a while with a
 * two-factor code or a passkey (ConsoleLock), and can be locked again early.
 *
 *   unlock   POST {workspace}/console/unlock          workspace.console.unlock          #[Audited]
 *   passkey  POST {workspace}/console/unlock/passkey  workspace.console.unlock.passkey  #[Audited]
 *   lock     POST {workspace}/console/lock            workspace.console.lock            #[NotAudited]
 */
import { Gate } from '@/server/auth/gate';
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { Activity } from '@/server/models/Activity';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';
import { resolveVerifyPasskey } from '@/server/passkeys/Actions/VerifyPasskey';
import { resolvePasskeyVerificationRequest } from '@/server/passkeys/Http/Requests';
import { AuthenticatorResponseVerificationException, InvalidDataException } from '@/server/passkeys/WebAuthn';
import { Audited, NotAudited, type ControllerAudit } from '@/server/support/Audit/AuditCoverage';
import { ConsoleLock } from '@/server/support/ConsoleLock';
import { json } from '../responses';
import type { Handler } from '../types';

export const audit: ControllerAudit = {
    unlock: Audited,
    passkey: Audited,
    lock: NotAudited('Ends the console window early; the unlock is what gets recorded'),
};

export const unlock: Handler = async (req) => {
    const workspace = req.routeParameter<Workspace>('workspace');
    const lock = new ConsoleLock(req.session(), undefined, req);
    await Gate.authorize('manageMachines', workspace);
    const data = await req.validate({ code: ['required', 'string', 'regex:/^\\d{6}$/'] });
    const user = req.user<User>() as User;

    if (await lock.requiresSetup(user)) {
        return json({ error: 'Turn on two-factor authentication to use the console.', code: 'two_factor_required' }, 403);
    }

    if (!(await lock.unlock(user, String(data.code)))) {
        throw ValidationException.withMessages({ code: 'That code didn’t work. Use the current one from your authenticator app.' });
    }
    await Activity.record(workspace, 'console.unlock', null, null, null, { minutes: ConsoleLock.MINUTES });

    return json({ unlockedUntil: lock.unlockedUntil()?.toIso8601String() ?? null });
};

export const passkey: Handler = async (req) => {
    // The PasskeyVerificationRequest is resolved (and validated) before the action runs, as PHP type-hints it.
    const request = await resolvePasskeyVerificationRequest(req);
    const workspace = req.routeParameter<Workspace>('workspace');
    const lock = new ConsoleLock(req.session(), undefined, req);
    await Gate.authorize('manageMachines', workspace);
    const user = req.user<User>() as User;

    if (!(await lock.passkeyWorks(user))) {
        return json({ error: 'A passkey can’t unlock the console on this domain. Use your authenticator app.', code: 'passkey_unavailable' }, 403);
    }

    try {
        await resolveVerifyPasskey().__invoke(request.credential(), request.verificationOptions(), user);
    } catch (e) {
        // WebauthnException: a ceremony check that failed, or authenticator data that doesn't parse.
        if (e instanceof AuthenticatorResponseVerificationException || e instanceof InvalidDataException) {
            throw ValidationException.withMessages({ credential: 'That passkey didn’t work. Try again.' });
        }
        throw e;
    }
    lock.open();
    await Activity.record(workspace, 'console.unlock', null, null, null, { minutes: ConsoleLock.MINUTES, via: 'passkey' });

    return json({ unlockedUntil: lock.unlockedUntil()?.toIso8601String() ?? null });
};

export const lock: Handler = async (req) => {
    const lock = new ConsoleLock(req.session());
    lock.lock();

    return json({ unlockedUntil: null });
};
