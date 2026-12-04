'use client';

/** resources/js/components/OAuthButtons.vue */
/* eslint-disable @next/next/no-html-link-for-pages -- the OAuth redirects leave the app (a full page load), as in the Vue component */
import { useEffect, useRef, useState } from 'react';
import LastUsedPill from '@/ui/components/LastUsedPill';
import ProviderLogo from '@/ui/components/ProviderLogo';
import { appButtonClasses } from '@/ui/lib/appButton';
import { loadGoogleIdentity } from '@/ui/lib/googleIdentity';
import { trans } from '@/ui/lib/i18n';

type Props = {
    providers: string[];
    lastUsed?: string | null;
    googleClientId?: string | null;
};

function sendCredential(credential: string): void {
    const form = document.createElement('form');
    form.method = 'POST';
    form.action = '/auth/google/credential';
    form.hidden = true;

    const fields: Record<string, string> = {
        _token: document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content ?? '',
        credential,
    };
    for (const [name, value] of Object.entries(fields)) {
        const input = document.createElement('input');
        input.type = 'hidden';
        input.name = name;
        input.value = value;
        form.append(input);
    }

    document.body.append(form);
    form.submit();
}

export default function OAuthButtons({ providers, lastUsed, googleClientId }: Props) {
    const googleSlot = useRef<HTMLDivElement>(null);
    const [googleReady, setGoogleReady] = useState(false);

    useEffect(() => {
        const slot = googleSlot.current;
        const clientId = googleClientId;
        if (!slot || !clientId) {
            return;
        }

        let observer: MutationObserver | null = null;
        let cancelled = false;

        loadGoogleIdentity()
            .then((identity) => {
                if (cancelled || !googleSlot.current) {
                    return;
                }

                observer = new MutationObserver(() => {
                    if (slot.querySelector('iframe')) {
                        setGoogleReady(true);
                        observer?.disconnect();
                    }
                });
                observer.observe(slot, { childList: true, subtree: true });

                identity.initialize({
                    client_id: clientId,
                    callback: (response) => {
                        if (response.credential) {
                            sendCredential(response.credential);
                        }
                    },
                    ux_mode: 'popup',
                    use_fedcm_for_button: true,
                });
                identity.renderButton(slot, {
                    type: 'standard',
                    theme: document.documentElement.classList.contains('dark') ? 'filled_black' : 'outline',
                    size: 'large',
                    shape: 'rectangular',
                    text: 'continue_with',
                    logo_alignment: 'left',
                    width: Math.min(400, Math.round(slot.offsetWidth)),
                    locale: document.documentElement.lang || undefined,
                });
            })
            .catch(() => {});

        return () => {
            cancelled = true;
            observer?.disconnect();
        };
        // Vue ran this once, on mount.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    if (!providers.length) return null;

    return (
        <div className="grid gap-2">
            {providers.includes('google') ? (
                <div className="relative grid min-h-10 items-center">
                    <a href="/auth/google/redirect" className={appButtonClasses('secondary', 'md', 'w-full')} hidden={googleReady}>
                        <ProviderLogo provider="google" className="size-4" />
                        {trans('Continue with Google') + ' '}
                        {lastUsed === 'google' ? <LastUsedPill /> : null}
                    </a>
                    {googleClientId ? (
                        <div
                            ref={googleSlot}
                            className={
                                'flex h-10 w-full justify-center [color-scheme:light] ' +
                                (googleReady ? '' : 'pointer-events-none absolute inset-0 opacity-0')
                            }
                            aria-hidden={!googleReady}
                        />
                    ) : null}
                </div>
            ) : null}
            {providers.includes('github') ? (
                <a href="/auth/github/redirect" className={appButtonClasses('secondary', 'md', 'w-full')}>
                    <ProviderLogo provider="github" className="size-4" />
                    {trans('Continue with GitHub') + ' '}
                    {lastUsed === 'github' ? <LastUsedPill /> : null}
                </a>
            ) : null}
        </div>
    );
}
