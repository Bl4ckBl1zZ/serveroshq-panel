/**
 * Framework and package events the app listens to or tests assert on, as classes with
 * their PHP names. The guard's events (Login, Logout, Failed...) live in
 * auth/events.ts and are re-exported here.
 *
 *   await Event.dispatch(new Verified(user));
 *   Event.assertDispatched(TwoFactorAuthenticationConfirmed);
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Email, SentMessage } from '@/server/mail/Email';

export {
    Attempting,
    Authenticated,
    CurrentDeviceLogout,
    Failed,
    Lockout,
    Login,
    Logout,
    OtherDeviceLogout,
    Validated,
} from '@/server/auth/events';

type User = any;

// ---------------------------------------------------------------- Illuminate\Auth\Events

export class Registered {
    static phpClass = 'Illuminate\\Auth\\Events\\Registered';
    constructor(readonly user: User) {}
}

export class Verified {
    static phpClass = 'Illuminate\\Auth\\Events\\Verified';
    constructor(readonly user: User) {}
}

export class PasswordReset {
    static phpClass = 'Illuminate\\Auth\\Events\\PasswordReset';
    constructor(readonly user: User) {}
}

export class PasswordResetLinkSent {
    static phpClass = 'Illuminate\\Auth\\Events\\PasswordResetLinkSent';
    constructor(readonly user: User) {}
}

// ---------------------------------------------------------------- Laravel\Fortify\Events

/** Laravel\Fortify\Events\TwoFactorAuthenticationEvent (the parent of the 2FA events). */
export abstract class TwoFactorAuthenticationEvent {
    static phpClass = 'Laravel\\Fortify\\Events\\TwoFactorAuthenticationEvent';
    constructor(readonly user: User) {}
}

export class TwoFactorAuthenticationChallenged extends TwoFactorAuthenticationEvent {
    static override phpClass = 'Laravel\\Fortify\\Events\\TwoFactorAuthenticationChallenged';
}

export class TwoFactorAuthenticationConfirmed extends TwoFactorAuthenticationEvent {
    static override phpClass = 'Laravel\\Fortify\\Events\\TwoFactorAuthenticationConfirmed';
}

export class TwoFactorAuthenticationDisabled extends TwoFactorAuthenticationEvent {
    static override phpClass = 'Laravel\\Fortify\\Events\\TwoFactorAuthenticationDisabled';
}

export class TwoFactorAuthenticationEnabled extends TwoFactorAuthenticationEvent {
    static override phpClass = 'Laravel\\Fortify\\Events\\TwoFactorAuthenticationEnabled';
}

export class TwoFactorAuthenticationFailed extends TwoFactorAuthenticationEvent {
    static override phpClass = 'Laravel\\Fortify\\Events\\TwoFactorAuthenticationFailed';
}

export class ValidTwoFactorAuthenticationCodeProvided extends TwoFactorAuthenticationEvent {
    static override phpClass = 'Laravel\\Fortify\\Events\\ValidTwoFactorAuthenticationCodeProvided';
}

export class RecoveryCodesGenerated {
    static phpClass = 'Laravel\\Fortify\\Events\\RecoveryCodesGenerated';
    constructor(readonly user: User) {}
}

export class RecoveryCodeReplaced {
    static phpClass = 'Laravel\\Fortify\\Events\\RecoveryCodeReplaced';
    constructor(
        readonly user: User,
        readonly code: string,
    ) {}
}

export class PasswordUpdatedViaController {
    static phpClass = 'Laravel\\Fortify\\Events\\PasswordUpdatedViaController';
    constructor(readonly user: User) {}
}

// ---------------------------------------------------------------- Laravel\Passkeys\Events

export class PasskeyRegistered {
    static phpClass = 'Laravel\\Passkeys\\Events\\PasskeyRegistered';
    constructor(
        readonly user: User,
        readonly passkey: any,
    ) {}
}

export class PasskeyDeleted {
    static phpClass = 'Laravel\\Passkeys\\Events\\PasskeyDeleted';
    constructor(
        readonly user: User,
        readonly passkey: any,
    ) {}
}

export class PasskeyVerified {
    static phpClass = 'Laravel\\Passkeys\\Events\\PasskeyVerified';
    constructor(
        readonly user: User,
        readonly passkey: any,
    ) {}
}

// ---------------------------------------------------------------- Illuminate\Mail\Events / Notifications

export class MessageSending {
    static phpClass = 'Illuminate\\Mail\\Events\\MessageSending';
    constructor(
        readonly message: Email,
        readonly data: Record<string, unknown> = {},
    ) {}
}

export class MessageSent {
    static phpClass = 'Illuminate\\Mail\\Events\\MessageSent';
    constructor(
        readonly sent: SentMessage,
        readonly data: Record<string, unknown> = {},
    ) {}
}

export class NotificationSending {
    static phpClass = 'Illuminate\\Notifications\\Events\\NotificationSending';
    constructor(
        readonly notifiable: unknown,
        readonly notification: unknown,
        readonly channel: string,
    ) {}
}

export class NotificationSent {
    static phpClass = 'Illuminate\\Notifications\\Events\\NotificationSent';
    constructor(
        readonly notifiable: unknown,
        readonly notification: unknown,
        readonly channel: string,
        readonly response: unknown = null,
    ) {}
}

export class NotificationFailed {
    static phpClass = 'Illuminate\\Notifications\\Events\\NotificationFailed';
    constructor(
        readonly notifiable: unknown,
        readonly notification: unknown,
        readonly channel: string,
        readonly data: Record<string, unknown> = {},
    ) {}
}
