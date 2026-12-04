'use client';

/** resources/js/layouts/settings/Layout.vue */
import type { ReactNode } from 'react';
import Heading from '@/ui/components/Heading';
import { Button } from '@/ui/components/ui/button';
import { Separator } from '@/ui/components/ui/separator';
import { useCurrentUrl } from '@/ui/composables/useCurrentUrl';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { cn, toUrl } from '@/ui/lib/utils';
import { edit as editAppearance } from '@/ui/routes/appearance';
import { edit as editProfile } from '@/ui/routes/profile';
import { edit as editSecurity } from '@/ui/routes/security';
import type { NavItem } from '@/ui/types';

export default function SettingsLayout({ children }: { children?: ReactNode; [prop: string]: unknown }) {
    const sidebarNavItems: NavItem[] = [
        {
            title: trans('Profile'),
            href: editProfile(),
        },
        {
            title: trans('Security'),
            href: editSecurity(),
        },
        {
            title: trans('Appearance'),
            href: editAppearance(),
        },
    ];

    const { isCurrentOrParentUrl } = useCurrentUrl();

    return (
        <div className="px-4 py-6">
            <Heading title={trans('Settings')} description={trans('Manage your profile and account settings')} />

            <div className="flex flex-col lg:flex-row lg:space-x-12">
                <aside className="w-full max-w-xl lg:w-48">
                    <nav className="flex flex-col space-y-1 space-x-0" aria-label={trans('Settings')}>
                        {sidebarNavItems.map((item) => (
                            <Button key={toUrl(item.href)} variant="ghost" className={cn('w-full justify-start', isCurrentOrParentUrl(toUrl(item.href)) && 'bg-muted')} asChild>
                                <Link href={toUrl(item.href)}>
                                    {item.icon ? <item.icon className="h-4 w-4" /> : null}
                                    {item.title}
                                </Link>
                            </Button>
                        ))}
                    </nav>
                </aside>

                <Separator className="my-6 lg:hidden" />

                <div className="flex-1 md:max-w-2xl">
                    <section className="max-w-xl space-y-12">{children}</section>
                </div>
            </div>
        </div>
    );
}
