/** resources/js/components/ManageTwoFactor.vue */
import { useEffect, useState } from 'react';
import InputError from '@/ui/components/InputError';
import TwoFactorRecoveryCodes from '@/ui/components/TwoFactorRecoveryCodes';
import TwoFactorSetupModal from '@/ui/components/TwoFactorSetupModal';
import { Input } from '@/ui/components/ui/input';
import AppButton from '@/ui/components/workspace/AppButton';
import Tile from '@/ui/components/workspace/Tile';
import { useTwoFactorAuth } from '@/ui/composables/useTwoFactorAuth';
import { trans } from '@/ui/lib/i18n';
import { Form } from '@/ui/lib/inertia';
import { SolarShieldCheck as ShieldCheck } from '@/ui/lib/solarIcons';
import { disable, enable } from '@/ui/routes/two-factor';

export type Props = {
    canManageTwoFactor?: boolean;
    requiresConfirmation?: boolean;
    twoFactorEnabled?: boolean;
    /** Falls through to the Tile, like Vue's attribute fallthrough. */
    id?: string;
};

export default function ManageTwoFactor({ canManageTwoFactor = false, requiresConfirmation = false, twoFactorEnabled = false, id }: Props) {
    const { hasSetupData, clearTwoFactorAuthData } = useTwoFactorAuth();
    const [showSetupModal, setShowSetupModal] = useState<boolean>(false);

    // clearTwoFactorAuthData is module level, so it never changes.
    useEffect(() => () => clearTwoFactorAuthData(), [clearTwoFactorAuthData]);

    if (!canManageTwoFactor) {
        return null;
    }

    return (
        <Tile id={id} title={trans('Two-factor authentication')} description={trans('A code from an authenticator app each time you sign in.')} icon={ShieldCheck}>
            <div className="flex flex-col gap-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                    {!twoFactorEnabled ? (
                        <p className="max-w-xl text-[13px]/5 text-(--ds-text-muted)">
                            {trans(
                                'Turn it on and you’ll be asked for a 6-digit code from an authenticator app, like 1Password or Google Authenticator, when you sign in.',
                            )}
                        </p>
                    ) : (
                        <p className="max-w-xl text-[13px]/5 text-(--ds-text-muted)">
                            <span className="font-medium text-(--ds-green)">{trans('On.')}</span>{' '}
                            {trans('You’ll be asked for a code from your authenticator app when you sign in.')}
                        </p>
                    )}

                    {!twoFactorEnabled ? (
                        hasSetupData ? (
                            <AppButton variant="primary" onClick={() => setShowSetupModal(true)}>
                                <ShieldCheck className="size-3.5" />
                                {trans('Continue setup')}
                            </AppButton>
                        ) : (
                            <Form {...enable.form()} onSuccess={() => setShowSetupModal(true)}>
                                {({ processing }) => (
                                    <AppButton type="submit" variant="primary" disabled={processing}>
                                        {trans('Turn on')}
                                    </AppButton>
                                )}
                            </Form>
                        )
                    ) : (
                        <Form {...disable.form()} className="flex w-full flex-col gap-1.5 sm:w-auto">
                            {({ errors, processing }) => (
                                <>
                                    <div className="flex flex-wrap items-center gap-2">
                                        <Input
                                            name="code"
                                            className="w-full sm:w-56"
                                            autoComplete="one-time-code"
                                            required
                                            aria-label={trans('Code from your app or a recovery code')}
                                            placeholder={trans('Code from your app or a recovery code')}
                                        />
                                        <AppButton type="submit" variant="danger" disabled={processing}>
                                            {trans('Turn off')}
                                        </AppButton>
                                    </div>
                                    <InputError message={errors.code} />
                                </>
                            )}
                        </Form>
                    )}
                </div>

                {twoFactorEnabled ? <TwoFactorRecoveryCodes /> : null}
            </div>

            <TwoFactorSetupModal isOpen={showSetupModal} onIsOpenChange={setShowSetupModal} requiresConfirmation={requiresConfirmation} twoFactorEnabled={twoFactorEnabled} />
        </Tile>
    );
}
