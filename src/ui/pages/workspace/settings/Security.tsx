/** resources/js/pages/workspace/settings/Security.vue */
import { useState } from 'react';
import type { ChangeEvent, ComponentType } from 'react';
import ConnectedAccounts from '@/ui/components/ConnectedAccounts';
import type { ConnectedAccount } from '@/ui/components/ConnectedAccounts';
import ExtensionSlot from '@/ui/components/ExtensionSlot';
import InputError from '@/ui/components/InputError';
import ManagePasskeys from '@/ui/components/ManagePasskeys';
import type { Props as ManagePasskeysProps } from '@/ui/components/ManagePasskeys';
import ManageTwoFactor from '@/ui/components/ManageTwoFactor';
import type { Props as ManageTwoFactorProps } from '@/ui/components/ManageTwoFactor';
import PasswordInput from '@/ui/components/PasswordInput';
import PasswordStrength from '@/ui/components/PasswordStrength';
import SecurityActivity from '@/ui/components/SecurityActivity';
import type { SecurityEvent } from '@/ui/components/SecurityActivity';
import SignedInDevices from '@/ui/components/SignedInDevices';
import type { SignedInDevice } from '@/ui/components/SignedInDevices';
import PickerMenu from '@/ui/components/workspace/PickerMenu';
import type { PickerOption } from '@/ui/components/workspace/PickerMenu';
import PlanLock from '@/ui/components/workspace/PlanLock';
import SettingsRow from '@/ui/components/workspace/SettingsRow';
import SingleSignOn from '@/ui/components/workspace/SingleSignOn';
import type { Sso } from '@/ui/components/workspace/sso';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import Tile from '@/ui/components/workspace/Tile';
import ToggleSwitch from '@/ui/components/workspace/ToggleSwitch';
import VerifiedDomains from '@/ui/components/workspace/VerifiedDomains';
import type { EmailDomains } from '@/ui/components/workspace/VerifiedDomains';
import { packageModules } from '@/ui/extensions';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Form, Head, router } from '@/ui/lib/inertia';
import { SolarKeyRound as KeyRound, SolarShieldCheck as ShieldCheck } from '@/ui/lib/solarIcons';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import { update as updatePassword } from '@/ui/routes/user-password';
import settings from '@/ui/routes/workspace/settings';
import type { Workspace } from '@/ui/types';

const slotParts = packageModules<ComponentType<Record<string, unknown>>>('slots/workspace/settings/Security');

type JoinMode = 'off' | 'auto' | 'request';

type GoogleSignIn = {
    available: boolean;
    verifiedDomains: string[];
    join: JoinMode;
    joinRole: string;
    requireGoogle: boolean;
    isOwner: boolean;
    signedInWithDomain: string | null;
    hasStaffRoles: boolean;
    hasCustomRoles: boolean;
    customRoles: { id: number; name: string }[];
};

type Props = {
    workspace: Workspace;
    passwordRules: string;
    hasPassword: boolean;
    connectedAccounts: ConnectedAccount[];
    devices: SignedInDevice[] | null;
    securityEvents: SecurityEvent[];
    canManageSettings: boolean;
    requireTwoFactor: boolean;
    withoutTwoFactor: { id: number; name: string; email: string }[];
    emailDomains: EmailDomains | null;
    googleSignIn: GoogleSignIn | null;
    sso?: Sso | null;
} & ManagePasskeysProps &
    ManageTwoFactorProps;

export default function Security(props: Props) {
    const { workspace, canManageSettings, withoutTwoFactor, emailDomains, canManageTwoFactor, requiresConfirmation, twoFactorEnabled, canManagePasskeys, passkeys } = props;

    const [requireOn, setRequireOn] = useState(props.requireTwoFactor);
    const [requireError, setRequireError] = useState<string | null>(null);

    function saveRequirement(value: boolean): void {
        setRequireOn(value);
        setRequireError(null);
        router.put(
            onWorkspace(settings.twoFactor(workspace.slug)).url,
            { require: value },
            {
                preserveScroll: true,
                onError: (errors) => {
                    setRequireError(errors.require ?? null);
                    setRequireOn(props.requireTwoFactor);
                },
            },
        );
    }

    const google = props.googleSignIn;
    const verifiedDomains = google?.verifiedDomains ?? [];

    const [joinMode, setJoinMode] = useState<JoinMode>(props.googleSignIn?.join ?? 'off');
    const [joinRole, setJoinRole] = useState<string>(props.googleSignIn?.joinRole ?? 'member');
    const [requireGoogle, setRequireGoogle] = useState(props.googleSignIn?.requireGoogle ?? false);
    useWatch(props.googleSignIn, (value) => {
        setJoinMode(value?.join ?? 'off');
        setJoinRole(value?.joinRole ?? 'member');
        setRequireGoogle(value?.requireGoogle ?? false);
    });

    const joinOptions: PickerOption<JoinMode>[] = [
        { value: 'off', label: trans('Only people you invite') },
        { value: 'auto', label: trans('Anyone on these domains joins') },
        { value: 'request', label: trans('Anyone on these domains can ask to join') },
    ];

    const staff = google?.hasStaffRoles ?? false;
    const roleOptions: PickerOption<string>[] = [
        { value: 'admin', label: trans('Admin') },
        ...(staff
            ? [
                  { value: 'member', label: trans('Member') },
                  { value: 'viewer', label: trans('Viewer') },
              ]
            : []),
        ...(google?.hasCustomRoles
            ? google.customRoles.map((role) => ({
                  value: `custom:${role.id}`,
                  label: role.name,
                  hint: trans('Your role'),
              }))
            : []),
    ];

    const [joinError, setJoinError] = useState<string | null>(null);
    function saveJoin(mode: JoinMode, role: string): void {
        setJoinError(null);
        router.put(
            onWorkspace(settings.domainJoin(workspace.slug)).url,
            { mode, role },
            {
                preserveScroll: true,
                onError: (errors) => {
                    setJoinError(errors.mode ?? errors.role ?? null);
                    setJoinMode(props.googleSignIn?.join ?? 'off');
                    setJoinRole(props.googleSignIn?.joinRole ?? 'member');
                },
            },
        );
    }

    const [requireGoogleError, setRequireGoogleError] = useState<string | null>(null);
    function saveRequireGoogle(value: boolean): void {
        setRequireGoogle(value);
        setRequireGoogleError(null);
        router.put(
            onWorkspace(settings.requireGoogle(workspace.slug)).url,
            { require: value },
            {
                preserveScroll: true,
                onError: (errors) => {
                    setRequireGoogleError(errors.require ?? null);
                    setRequireGoogle(props.googleSignIn?.requireGoogle ?? false);
                },
            },
        );
    }

    const [password, setPassword] = useState('');
    function onPassword(event: ChangeEvent<HTMLInputElement>): void {
        setPassword(event.target.value);
    }

    return (
        <>
            <Head title={trans('Security')} />

            <div className="flex flex-col">
                {canManageSettings ? (
                    <Tile id="workspace-security" title={trans('Workspace security')} description={trans('Rules for everyone in :name.', { name: String(workspace.name) })} icon={ShieldCheck}>
                        <div className="flex flex-col gap-5">
                            <div className="flex items-start justify-between gap-6">
                                <div className="flex flex-col gap-1">
                                    <span className="text-sm font-medium">{trans('Require two-factor sign-in')}</span>
                                    <span className="text-[13px]/5 text-(--ds-text-muted)">
                                        {` ${trans('Members need an authenticator app or a passkey to open this workspace. Anyone without one is asked to set it up first, owners included.')} `}
                                    </span>
                                </div>
                                <ToggleSwitch value={requireOn} label={trans('Require two-factor sign-in')} onValueChange={saveRequirement} />
                            </div>
                            <InputError message={requireError ?? undefined} />

                            {withoutTwoFactor.length > 0 ? (
                                <div className="flex flex-col gap-2 border-t border-(--ds-divider) pt-4">
                                    <span className="text-[13px]/5 text-(--ds-text-muted)">
                                        {trans(':length :valueValue without two-factor sign-in:value2', {
                                            length: String(withoutTwoFactor.length ?? ''),
                                            valueValue: withoutTwoFactor.length === 1 ? trans('person') : trans('people'),
                                            value2: requireOn ? ' ' + trans('(they can’t open the workspace yet)') : '',
                                        })}
                                    </span>
                                    <ul className="flex flex-wrap gap-1.5">
                                        {withoutTwoFactor.map((member) => (
                                            <li key={member.id} className="rounded-md bg-(--ds-hover) px-2 py-0.5 text-[12.5px]/5" title={member.email}>
                                                {member.name}
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            ) : (
                                <p className="border-t border-(--ds-divider) pt-4 text-[13px]/5 text-(--ds-green)">{` ${trans('Everyone in this workspace has two-factor sign-in.')} `}</p>
                            )}
                        </div>
                    </Tile>
                ) : null}

                {emailDomains ? <VerifiedDomains emailDomains={emailDomains} /> : null}

                {google ? (
                    <section id="google-sign-in" className="flex flex-col gap-3" aria-labelledby="google-sign-in-heading">
                        <div className="flex flex-col gap-0.5">
                            <h2 id="google-sign-in-heading" className="text-[15px]/6 font-semibold tracking-[-0.01em]">
                                {trans('Sign in with Google')}
                            </h2>
                            <p className="text-[13px]/5 text-(--ds-text-muted)">
                                {trans('Let people with a Google account on your verified domains join :name, and require Google sign-in.', { name: String(workspace.name) }) + ' '}
                                {emailDomains ? (
                                    <a href="#verified-domains" className="underline underline-offset-2 hover:text-(--ds-text)">
                                        {trans('Manage domains')}
                                    </a>
                                ) : null}
                            </p>
                        </div>

                        <PlanLock
                            locked={!google.available}
                            feature={trans('Verified domains')}
                            plan="pro"
                            description={trans('Let your team in with their company Google accounts, and require Google sign-in.')}
                        >
                            <div className="flex flex-col gap-3">
                                <div className="ds-tile ds-tile-rows flex flex-col">
                                    <div className="ds-tile-row flex flex-wrap items-center justify-between gap-x-6 gap-y-3 px-5 py-3.5">
                                        <div className="flex min-w-0 flex-col gap-0.5">
                                            <span className="text-[13.5px]/5 font-medium">{trans('Who can join')}</span>
                                            <span className="text-[13px]/5 text-(--ds-text-muted)">
                                                {verifiedDomains.length
                                                    ? trans('For people who sign in with a Google account on a verified domain.')
                                                    : trans('Starts working once a domain is verified.')}
                                            </span>
                                        </div>
                                        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
                                            <div className="w-full sm:w-72">
                                                <PickerMenu<JoinMode>
                                                    id="domain-join"
                                                    value={joinMode}
                                                    options={joinOptions}
                                                    onValueChange={(value) => {
                                                        setJoinMode(value);
                                                        saveJoin(value, joinRole);
                                                    }}
                                                />
                                            </div>
                                            {joinMode !== 'off' ? (
                                                <div className="w-full sm:w-40">
                                                    <PickerMenu<string>
                                                        id="domain-join-role"
                                                        value={joinRole}
                                                        options={roleOptions}
                                                        onValueChange={(value) => {
                                                            setJoinRole(value);
                                                            saveJoin(joinMode, value);
                                                        }}
                                                    />
                                                </div>
                                            ) : null}
                                        </div>
                                        <InputError className="w-full" message={joinError ?? undefined} />
                                    </div>

                                    <div className="ds-tile-row flex flex-col gap-2 px-5 py-3.5">
                                        <div className="flex items-start justify-between gap-6">
                                            <div className="flex min-w-0 flex-col gap-0.5">
                                                <span className="text-[13.5px]/5 font-medium">{trans('Require Google sign-in')}</span>
                                                <span className="text-[13px]/5 text-(--ds-text-muted)">
                                                    {trans('Members get in only after signing in with Google on one of your domains. The owner can always get in.')}
                                                </span>
                                            </div>
                                            <ToggleSwitch
                                                value={requireGoogle}
                                                label={trans('Require Google sign-in')}
                                                disabled={!requireGoogle && !verifiedDomains.length}
                                                onValueChange={saveRequireGoogle}
                                            />
                                        </div>
                                        {!requireGoogle && verifiedDomains.length && !google.isOwner && !google.signedInWithDomain ? (
                                            <p className="text-[12.5px]/5 text-(--ds-text-faint)">
                                                {trans('To turn it on, sign in with Google on :domains first, so you can still get in.', { domains: verifiedDomains.join(', ') })}
                                            </p>
                                        ) : null}
                                        <InputError message={requireGoogleError ?? undefined} />
                                    </div>
                                </div>
                            </div>
                        </PlanLock>
                    </section>
                ) : null}

                {props.sso ? <SingleSignOn sso={props.sso} workspaceName={String(workspace.name)} /> : null}

                <ExtensionSlot parts={slotParts} name="workspace/settings/Security/after-google-sign-in" workspaceName={String(workspace.name)} />

                <Tile
                    id="password"
                    title={props.hasPassword ? trans('Password') : trans('Set a password')}
                    description={
                        props.hasPassword
                            ? trans('Your password for every workspace you’re in.')
                            : trans('You signed up with Google or GitHub, so you don’t have a password yet. Set one to sign in with your email too.')
                    }
                    icon={KeyRound}
                >
                    <Form
                        {...updatePassword.form()}
                        options={{ preserveScroll: true }}
                        resetOnSuccess
                        resetOnError={['password', 'password_confirmation', 'current_password']}
                        onSuccess={() => setPassword('')}
                        onError={() => setPassword('')}
                        className="grid gap-x-8 gap-y-6 md:grid-cols-2"
                    >
                        {({ errors, processing, recentlySuccessful }) => (
                            <>
                                {props.hasPassword ? (
                                    <SettingsRow label={trans('Current password')} inputId="current_password" wide>
                                        <PasswordInput id="current_password" name="current_password" autoComplete="current-password" />
                                        <InputError message={errors.current_password} />
                                    </SettingsRow>
                                ) : null}
                                <SettingsRow label={trans('New password')} inputId="password">
                                    <PasswordInput id="password" name="password" onChange={onPassword} autoComplete="new-password" passwordrules={props.passwordRules} />
                                    <InputError message={errors.password} />
                                    <PasswordStrength password={password} rules={props.passwordRules} />
                                </SettingsRow>
                                <SettingsRow label={trans('Confirm password')} inputId="password_confirmation">
                                    <PasswordInput id="password_confirmation" name="password_confirmation" autoComplete="new-password" passwordrules={props.passwordRules} />
                                    <InputError message={errors.password_confirmation} />
                                </SettingsRow>
                                <div className="flex justify-end md:col-span-2">
                                    <SubmitButton processing={processing} done={recentlySuccessful} />
                                </div>
                            </>
                        )}
                    </Form>
                </Tile>

                <ConnectedAccounts id="connected-accounts" accounts={props.connectedAccounts} hasPassword={props.hasPassword} />

                <ManageTwoFactor id="two-factor" canManageTwoFactor={canManageTwoFactor} requiresConfirmation={requiresConfirmation} twoFactorEnabled={twoFactorEnabled} />

                <ManagePasskeys id="passkeys" canManagePasskeys={canManagePasskeys} passkeys={passkeys} />

                {props.devices ? <SignedInDevices id="devices" devices={props.devices} /> : null}

                <SecurityActivity id="security-activity" events={props.securityEvents} />
            </div>
        </>
    );
}
