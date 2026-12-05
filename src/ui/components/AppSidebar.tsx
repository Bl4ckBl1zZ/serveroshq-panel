/** resources/js/components/AppSidebar.vue */
import type { ReactNode } from 'react';
import AppLogo from '@/ui/components/AppLogo';
import NavMain from '@/ui/components/NavMain';
import NavUser from '@/ui/components/NavUser';
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/ui/components/ui/sidebar';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { SolarLayoutGrid as LayoutGrid } from '@/ui/lib/solarIcons';
import { dashboard } from '@/ui/routes';
import type { NavItem } from '@/ui/types';

export default function AppSidebar({ children }: { children?: ReactNode }) {
    const mainNavItems: NavItem[] = [
        {
            title: trans('Dashboard'),
            href: dashboard(),
            icon: LayoutGrid,
        },
    ];

    return (
        <>
            <Sidebar collapsible="icon" variant="inset">
                <SidebarHeader>
                    <SidebarMenu>
                        <SidebarMenuItem>
                            <SidebarMenuButton size="lg" asChild>
                                <Link href={dashboard.url()}>
                                    <AppLogo />
                                </Link>
                            </SidebarMenuButton>
                        </SidebarMenuItem>
                    </SidebarMenu>
                </SidebarHeader>

                <SidebarContent>
                    <NavMain items={mainNavItems} />
                </SidebarContent>

                <SidebarFooter>
                    <NavUser />
                </SidebarFooter>
            </Sidebar>
            {children}
        </>
    );
}
