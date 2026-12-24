/**
 * App\Support\Audit\AccountEventLine (app/Support/Audit/AccountEventLine.php):
 * the sentence for an account event, for the person ("your") or for staff ("their").
 */
import { __ } from '@/server/laravel/translator';
import type { AccountEvent } from '@/server/models/AccountEvent';

type Line = [string, Record<string, string>];

/** Extensions::accountEventText (packages add their own events; none are ported). */
const extensionTexts = new Map<string, string>();
export function addAccountEventText(event: string, text: string): void {
    extensionTexts.set(event, text);
}

function provider(key: unknown): string {
    if (key === 'github') return 'GitHub';
    if (key === 'google') return 'Google';
    return key === null || key === undefined ? '' : String(key);
}

function signIn(method: string | null, twoFactor: boolean, providerName: string): Line {
    if (method === 'passkey') return ['Signed in with a passkey', {}];
    if (method === 'recovery_code') return ['Signed in with a recovery code', {}];
    if (method === 'sso') return ['Signed in with SSO', {}];
    if (method === 'google' || method === 'github') return [twoFactor ? 'Signed in with :provider and a two-factor code' : 'Signed in with :provider', { provider: providerName }];
    return [twoFactor ? 'Signed in with your password and a two-factor code' : 'Signed in with your password', {}];
}

const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

export const AccountEventLine = {
    text(e: AccountEvent, staff = false): string {
        const meta = (e.meta ?? {}) as Record<string, unknown>;
        let line: Line;
        switch (e.event) {
            case 'signin':
                line = signIn(e.method, Boolean(meta.two_factor ?? false), provider(e.method));
                break;
            case 'account.created':
                line =
                    e.method === 'google' || e.method === 'github'
                        ? ['Created your account with :provider', { provider: provider(e.method) }]
                        : e.method === 'sso'
                          ? ['Created your account with SSO', {}]
                          : ['Created your account', {}];
                break;
            case 'signin.failed':
                line = [meta.reason === 'code' ? 'Sign-in failed: wrong two-factor code' : 'Sign-in failed: wrong password', {}];
                break;
            case 'signin.locked_out':
                line = ['Sign-in paused after too many wrong tries', {}];
                break;
            case 'signout':
                line = ['Signed out', {}];
                break;
            case 'password.changed':
                line = ['Changed your password', {}];
                break;
            case 'password.set':
                line = ['Set a password', {}];
                break;
            case 'password.command':
                line = ['Password set on the server, from the command line', {}];
                break;
            case 'password.reset':
                line = ['Reset your password from an email link', {}];
                break;
            case 'password.reset_requested':
                line = ['Password reset link sent', {}];
                break;
            case 'email.verified':
                line = ['Verified your email address', {}];
                break;
            case 'email.changed':
                line = ['Changed your email to :email', { email: str(meta.email) }];
                break;
            case 'name.changed':
                line = ['Changed your name to :name', { name: str(meta.name) }];
                break;
            case 'avatar.changed':
                line = ['Changed your profile picture', {}];
                break;
            case 'avatar.removed':
                line = ['Removed your profile picture', {}];
                break;
            case 'two_factor.on':
                line = ['Turned on two-factor sign-in', {}];
                break;
            case 'two_factor.off':
                line = ['Turned off two-factor sign-in', {}];
                break;
            case 'two_factor.recovery_codes':
                line = ['Made new recovery codes', {}];
                break;
            case 'passkey.added':
                line = ['Added the passkey :name', { name: str(meta.name) }];
                break;
            case 'passkey.removed':
                line = ['Removed the passkey :name', { name: str(meta.name) }];
                break;
            case 'social.connected':
                line = ['Connected :provider', { provider: provider(meta.provider ?? null) }];
                break;
            case 'social.disconnected':
                line = ['Disconnected :provider', { provider: provider(meta.provider ?? null) }];
                break;
            case 'sso.linked':
                line = ['Linked your account to :connection at :workspace', { connection: str(meta.connection), workspace: str(meta.workspace) }];
                break;
            case 'sign_in_methods.cleared':
                line = ['Removed every sign-in method added before the email was confirmed', {}];
                break;
            case 'sessions.signed_out': {
                const scope = meta.scope ?? 'everywhere';
                line =
                    scope === 'one'
                        ? ['Signed out :device', { device: meta.device === null || meta.device === undefined ? __('a device') : String(meta.device) }]
                        : scope === 'others'
                          ? ['Signed out every other device', {}]
                          : ['Signed out everywhere', {}];
                break;
            }
            case 'mcp_terms.accepted':
                line = ['Accepted the MCP terms', {}];
                break;
            case 'marketing_emails.on':
                line = ['Turned on emails about ServerOS updates and offers', {}];
                break;
            case 'marketing_emails.off':
                line = ['Turned off emails about ServerOS updates and offers', {}];
                break;
            case 'account.deleted':
                line = ['Deleted the account', {}];
                break;
            case 'account.suspended':
                line = ['Suspended your account', {}];
                break;
            case 'account.unsuspended':
                line = ['Lifted the suspension on your account', {}];
                break;
            default:
                line = [extensionTexts.get(e.event) ?? e.event, {}];
        }

        let [text] = line;
        const values = line[1];
        if (staff) {
            text = text.replace(/\byour\b/g, 'their').replace(/\byou\b/g, 'them');
            for (const [key, value] of Object.entries(values)) text = text.split(':' + key).join(value);
            return text;
        }
        return __(text, values);
    },

    tone(e: AccountEvent): string {
        switch (e.event) {
            case 'signin.failed':
            case 'signin.locked_out':
            case 'two_factor.off':
            case 'passkey.removed':
            case 'social.disconnected':
            case 'sign_in_methods.cleared':
                return 'warn';
            case 'account.suspended':
            case 'account.deleted':
                return 'bad';
            case 'two_factor.on':
            case 'passkey.added':
            case 'account.unsuspended':
                return 'good';
            default:
                return 'neutral';
        }
    },
};
