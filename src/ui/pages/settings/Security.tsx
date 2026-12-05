/** resources/js/pages/settings/Security.vue */
import { useState } from 'react';
import type { ChangeEvent } from 'react';
import ConnectedAccounts from '@/ui/components/ConnectedAccounts';
import type { ConnectedAccount } from '@/ui/components/ConnectedAccounts';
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
import SettingsRow from '@/ui/components/workspace/SettingsRow';
import SubmitButton from '@/ui/components/workspace/SubmitButton';
import Tile from '@/ui/components/workspace/Tile';
import { trans } from '@/ui/lib/i18n';
import { Form, Head } from '@/ui/lib/inertia';
import { SolarKeyRound as KeyRound } from '@/ui/lib/solarIcons';
import { edit } from '@/ui/routes/security';
import { update } from '@/ui/routes/user-password';

type Props = {
    passwordRules: string;
    hasPassword: boolean;
    connectedAccounts: ConnectedAccount[];
    devices: SignedInDevice[] | null;
    securityEvents: SecurityEvent[];
} & ManagePasskeysProps &
    ManageTwoFactorProps;

export default function Security(props: Props) {
    const { canManageTwoFactor, requiresConfirmation, twoFactorEnabled, canManagePasskeys, passkeys } = props;

    const [password, setPassword] = useState('');
    function onPassword(event: ChangeEvent<HTMLInputElement>): void {
        setPassword(event.target.value);
    }

    return (
        <>
            <Head title={trans('Security settings')} />

            <h1 className="sr-only">{trans('Security settings')}</h1>

            <div className="flex flex-col gap-5">
                <Tile
                    title={props.hasPassword ? trans('Password') : trans('Set a password')}
                    description={
                        props.hasPassword
                            ? trans('Your password for every workspace you’re in.')
                            : trans('You signed up with Google or GitHub, so you don’t have a password yet. Set one to sign in with your email too.')
                    }
                    icon={KeyRound}
                >
                    <Form
                        {...update.form()}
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
                                    <PasswordInput id="password" name="password" autoComplete="new-password" passwordrules={props.passwordRules} onChange={onPassword} />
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

                <ConnectedAccounts accounts={props.connectedAccounts} hasPassword={props.hasPassword} />

                <ManageTwoFactor canManageTwoFactor={canManageTwoFactor} requiresConfirmation={requiresConfirmation} twoFactorEnabled={twoFactorEnabled} />

                <ManagePasskeys canManagePasskeys={canManagePasskeys} passkeys={passkeys} />

                {props.devices ? <SignedInDevices devices={props.devices} /> : null}

                <SecurityActivity events={props.securityEvents} />
            </div>
        </>
    );
}

Security.layout = () => ({
    breadcrumbs: [
        {
            title: trans('Security settings'),
            href: edit(),
        },
    ],
});
