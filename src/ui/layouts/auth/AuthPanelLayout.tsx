'use client';

/** resources/js/layouts/auth/AuthPanelLayout.vue */
import { useLayoutEffect } from 'react';
import type { ReactNode } from 'react';
import WelcomeBand from '@/ui/components/welcome/WelcomeBand';
import { getStoredAppearance, updateTheme } from '@/ui/composables/useAppearance';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { home } from '@/ui/routes';
import type { SharedProps } from '@/ui/types';

// Every sign-in page (sign in, sign up, two-factor, confirm password, reset, verify, invites, SSO), laid out
// as serveros.com's own sign-in pages are (the site's ColourAuth): the form on the navy, with the title at
// the top of its column, and on wide screens the pixel band with the real dashboard set into it. Below
// 1024px the band goes and the form has the page to itself. It's the same on cloud and self-hosted.
//
// terms: the "By continuing you agree" line, for the pages that sign someone in or up. Steps taken once
// signed in (confirm password, two-factor, verify email) leave it out.
type Props = { title?: string; description?: string; terms?: boolean; children?: ReactNode };

export default function AuthPanelLayout({ title, description, terms, children }: Props) {
    const brand = usePage<SharedProps>().props.brand;

    // Drawn on the navy, whatever the dashboard's theme; the theme comes back on the way out.
    // A layout effect, so it's dark before the first paint and before the Google button picks its theme.
    useLayoutEffect(() => {
        updateTheme('dark');
        return () => updateTheme(getStoredAppearance() || 'system');
    }, []);

    return (
        <div className="au flex min-h-svh font-ui antialiased">
            <div className="flex min-w-0 flex-1 flex-col px-5 pt-6 pb-8 sm:px-8 sm:pt-7">
                <header className="flex items-center justify-between gap-4">
                    <Link
                        href={home.url()}
                        aria-label={trans('Back to ServerOS')}
                        className="inline-flex items-center gap-[9px] text-(--au-ink) focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-(--au-muted)"
                    >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src="/images/landing/serveros-logo.svg" alt="" className="size-[20px] object-contain" />
                        <span className="text-[19px]/[22px] font-semibold tracking-[-0.03em]">ServerOS</span>
                    </Link>
                </header>

                <main id="main" className="flex flex-1 flex-col items-center justify-center py-14">
                    <div className="w-full max-w-[360px]">
                        {title ? (
                            <>
                                <h1 className="au-title">{title}</h1>
                                {description ? <p className="au-lede">{description}</p> : null}
                            </>
                        ) : null}

                        <div className={title ? 'mt-8' : ''}>{children}</div>

                        {terms && (brand.terms || brand.privacy) ? (
                            <p className="mt-10 text-center text-[12px]/[18px] text-balance text-(--au-muted)">
                                {trans('By continuing you agree to our') + ' '}
                                {brand.terms ? (
                                    <a href={brand.terms} className="au-link">
                                        {trans('terms')}
                                    </a>
                                ) : null}
                                {brand.terms && brand.privacy ? ' ' + trans('and') + ' ' : null}
                                {brand.privacy ? (
                                    <a href={brand.privacy} className="au-link">
                                        {trans('privacy policy')}
                                    </a>
                                ) : null}
                                .
                            </p>
                        ) : null}
                    </div>
                </main>
            </div>

            <WelcomeBand className="hidden lg:block">
                <div className="absolute top-[24%] left-[10%] w-[1200px] overflow-hidden border border-r-0 border-white/[0.16] bg-[#181818] shadow-[0_1px_2px_rgb(20_19_30/0.5),0_32px_80px_-24px_rgb(20_19_30/0.85)]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                        src="/images/welcome/dashboard.webp"
                        alt=""
                        width="1920"
                        height="1200"
                        loading="lazy"
                        decoding="async"
                        className="block h-auto w-full select-none"
                    />
                </div>
            </WelcomeBand>
        </div>
    );
}
