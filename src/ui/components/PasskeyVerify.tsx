'use client';

/** resources/js/components/PasskeyVerify.vue */
import { usePasskeyVerify } from '@laravel/passkeys/react';
import InputError from '@/ui/components/InputError';
import LastUsedPill from '@/ui/components/LastUsedPill';
import { Separator } from '@/ui/components/ui/separator';
import { Spinner } from '@/ui/components/ui/spinner';
import { appButtonClasses } from '@/ui/lib/appButton';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { SolarKeyRound as KeyRound } from '@/ui/lib/solarAuthIcons';

type UrlMethodPair = { url: string; method: string };

type Props = {
    routes?: {
        options: UrlMethodPair;
        submit: UrlMethodPair;
    };
    label?: string;
    loadingLabel?: string;
    separator?: string;
    hideSeparator?: boolean;
    lastUsed?: boolean;
};

export default function PasskeyVerify(props: Props) {
    const { verify, isLoading, error, isSupported } = usePasskeyVerify({
        ...(props.routes
            ? {
                  routes: {
                      options: props.routes.options.url,
                      submit: props.routes.submit.url,
                  },
              }
            : {}),
        onSuccess: (response) => {
            router.visit(response.redirect ?? '/dashboard');
        },
    });

    if (!isSupported) return null;

    return (
        <div>
            <div className="grid gap-2">
                <button className={appButtonClasses('secondary', 'md', 'w-full')} type="button" onClick={() => void verify()} disabled={isLoading}>
                    {isLoading ? <Spinner /> : <KeyRound className="h-4 w-4" />}
                    {isLoading ? (props.loadingLabel ?? trans('Authenticating...')) : (props.label ?? trans('Sign in with a passkey'))}
                    {props.lastUsed && !isLoading ? <LastUsedPill /> : null}
                </button>

                {error ? (
                    <div className="text-center">
                        <InputError message={error} />
                    </div>
                ) : null}
            </div>

            {!props.hideSeparator ? (
                <div className="relative my-6">
                    <div className="absolute inset-0 flex items-center">
                        <Separator className="w-full" />
                    </div>
                    <div className="relative flex justify-center text-xs uppercase">
                        <span className="bg-background px-2 text-muted-foreground">{props.separator ?? trans('Or continue with email')}</span>
                    </div>
                </div>
            ) : null}
        </div>
    );
}
