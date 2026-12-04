'use client';

/** resources/js/layouts/auth/AuthPanelLayout.vue */
import type { ComponentType, CSSProperties, ReactNode } from 'react';
import ExtensionSlot from '@/ui/components/ExtensionSlot';
import { packageModules } from '@/ui/extensions';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { home } from '@/ui/routes';
import type { SharedProps } from '@/ui/types';

const mark = 'url(/images/landing/serveros-logo.svg)';

export default function AuthPanelLayout({ title, description, children }: { title?: string; description?: string; children?: ReactNode }) {
    const slotParts = packageModules<ComponentType<Record<string, unknown>>>('slots/layouts/AuthPanelLayout');
    const brand = usePage<SharedProps>().props.brand;

    return (
        <div className="auth-page marketing-page ds-root flex min-h-svh bg-(--auth-ground) p-1.5 font-ui text-(--ds-text) antialiased">
            <div className="flex min-w-0 flex-1 flex-col items-center justify-between gap-10 py-10 lg:py-14">
                <Link
                    href={home.url()}
                    aria-label={trans('Back to ServerOS')}
                    className="flex items-center gap-2 text-(--auth-ink) focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-(--ds-ring)"
                >
                    <span
                        aria-hidden="true"
                        className="inline-block h-[17px] w-[15px] bg-current"
                        style={
                            {
                                maskImage: mark,
                                WebkitMaskImage: mark,
                                maskSize: '100% 100%',
                                WebkitMaskSize: '100% 100%',
                            } as CSSProperties
                        }
                    />
                    <span className="text-[16px]/5 font-semibold tracking-[-0.03em]">ServerOS</span>
                </Link>

                <main className="w-full max-w-[392px] px-6">
                    {title || description ? (
                        <div className="mb-6 flex flex-col items-center gap-2 text-center">
                            {title ? <h1 className="text-[20px]/7 font-semibold tracking-[-0.01em] text-(--auth-ink)">{title}</h1> : null}
                            {description ? <p className="text-[14px]/[21px] text-pretty text-(--auth-muted)">{description}</p> : null}
                        </div>
                    ) : null}
                    <div className="auth-form auth-compact">{children}</div>
                    {brand.terms && brand.privacy ? (
                        <p className="mt-6 text-center text-[12px]/[18px] text-balance text-(--auth-faint)">
                            {' ' + trans('By continuing you agree to our') + ' '}
                            <a href={brand.terms} className="text-(--auth-link) underline decoration-(--auth-link-line) underline-offset-2 hover:text-(--auth-ink)">
                                {trans('Terms')}
                            </a>{' '}
                            {trans('and')}{' '}
                            <a href={brand.privacy} className="text-(--auth-link) underline decoration-(--auth-link-line) underline-offset-2 hover:text-(--auth-ink)">
                                {trans('Privacy policy')}
                            </a>
                            .
                        </p>
                    ) : brand.terms || brand.privacy ? (
                        <p className="mt-6 text-center text-[12px]/[18px] text-balance text-(--auth-faint)">
                            {' ' + trans('By continuing you agree to our') + ' '}
                            <a href={brand.terms ?? brand.privacy ?? undefined} className="text-(--auth-link) underline decoration-(--auth-link-line) underline-offset-2 hover:text-(--auth-ink)">
                                {brand.terms ? trans('Terms') : trans('Privacy policy')}
                            </a>
                            .
                        </p>
                    ) : null}
                </main>

                <footer className="text-[12px]/[14px] text-(--auth-faint)" suppressHydrationWarning>
                    {brand.company ? `© ${new Date().getFullYear()} ${brand.company}` : null}
                </footer>
            </div>

            <ExtensionSlot name="layouts/AuthPanelLayout/art" parts={slotParts} />
        </div>
    );
}
