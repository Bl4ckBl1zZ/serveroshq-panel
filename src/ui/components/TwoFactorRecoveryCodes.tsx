/** resources/js/components/TwoFactorRecoveryCodes.vue */
import { RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import AlertError from '@/ui/components/AlertError';
import AppButton from '@/ui/components/workspace/AppButton';
import { twoFactorAuthState, useTwoFactorAuth } from '@/ui/composables/useTwoFactorAuth';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { Form } from '@/ui/lib/inertia';
import { SolarEye as Eye, SolarEyeOff as EyeOff, SolarLockKeyhole as LockKeyhole } from '@/ui/lib/solarIcons';
import { regenerateRecoveryCodes } from '@/ui/routes/two-factor';

export default function TwoFactorRecoveryCodes() {
    const { recoveryCodesList, fetchRecoveryCodes, errors } = useTwoFactorAuth();
    const [isRecoveryCodesVisible, setIsRecoveryCodesVisible] = useState<boolean>(false);
    const recoveryCodeSectionRef = useRef<HTMLDivElement>(null);

    // The latest fetch, for the mount effect (useHttp hands out a new one each render).
    const fetchRef = useRef(fetchRecoveryCodes);
    useEffect(() => {
        fetchRef.current = fetchRecoveryCodes;
    });

    const toggleRecoveryCodesVisibility = async () => {
        if (!isRecoveryCodesVisible && !recoveryCodesList.length) {
            await fetchRecoveryCodes();
        }

        setIsRecoveryCodesVisible(!isRecoveryCodesVisible);
    };

    // Vue scrolled after nextTick once the codes were shown.
    useWatch(isRecoveryCodesVisible, (visible) => {
        if (visible) {
            recoveryCodeSectionRef.current?.scrollIntoView({ behavior: 'smooth' });
        }
    });

    useEffect(() => {
        if (!twoFactorAuthState().recoveryCodesList.length) {
            void fetchRef.current();
        }
    }, []);

    const VisibilityIcon = isRecoveryCodesVisible ? EyeOff : Eye;

    return (
        <div className="flex flex-col gap-3 rounded-[10px] border border-(--ds-border) bg-(--ds-subtle)/40 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="flex items-center gap-2 text-sm font-medium">
                        <LockKeyhole className="size-3.5" strokeWidth={2} />
                        {trans('Recovery codes')}
                    </span>
                    <span className="max-w-lg text-[13px]/5 text-(--ds-text-muted)">
                        {trans('Get back in if you lose your authenticator app. Keep them somewhere safe, like a password manager.')}
                    </span>
                </div>
                <div className="flex flex-wrap gap-2 select-none">
                    <AppButton size="sm" onClick={toggleRecoveryCodesVisibility}>
                        <VisibilityIcon className="size-3.5" />
                        {trans(':value codes', {
                            value: isRecoveryCodesVisible ? trans('Hide') : trans('Show'),
                        })}
                    </AppButton>
                    {isRecoveryCodesVisible && recoveryCodesList.length ? (
                        <Form {...regenerateRecoveryCodes.form()} method="post" options={{ preserveScroll: true }} onSuccess={() => void fetchRecoveryCodes()}>
                            {({ processing }) => (
                                <AppButton size="sm" variant="quiet" type="submit" disabled={processing}>
                                    <RefreshCw className="size-3.5" />
                                    {trans('New codes')}
                                </AppButton>
                            )}
                        </Form>
                    ) : null}
                </div>
            </div>

            {isRecoveryCodesVisible ? (
                errors?.length ? (
                    <AlertError errors={errors} />
                ) : (
                    <>
                        <div ref={recoveryCodeSectionRef} className="grid gap-1 rounded-md border border-(--ds-border) bg-(--ds-field) p-3 font-ui-mono text-[13px]/5 sm:grid-cols-2">
                            {!recoveryCodesList.length
                                ? Array.from({ length: 8 }, (_, i) => i + 1).map((n) => <div key={n} className="h-4 animate-pulse rounded bg-(--ds-hover)" />)
                                : recoveryCodesList.map((code, index) => <div key={index}>{code}</div>)}
                        </div>
                        <p className="text-xs text-(--ds-text-muted) select-none">
                            {trans('Each code works once. Use :button to get a fresh set; the old ones stop working.', )
                                .split(':button')
                                .map((part, index) => (index === 0 ? part : [<strong key={index}>{trans('New codes')}</strong>, part]))}
                        </p>
                    </>
                )
            ) : null}
        </div>
    );
}
