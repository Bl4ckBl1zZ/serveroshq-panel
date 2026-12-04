/** resources/js/components/NavUser.vue */
import { ChevronsUpDown } from 'lucide-react';
import UserInfo from '@/ui/components/UserInfo';
import UserMenuContent from '@/ui/components/UserMenuContent';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/ui/components/ui/sidebar';
import { usePage } from '@/ui/lib/inertia';
import type { SharedProps } from '@/ui/types';

export default function NavUser() {
    const page = usePage<SharedProps>();
    const user = page.props.auth.user;
    const { isMobile, state } = useSidebar();

    return (
        <SidebarMenu>
            <SidebarMenuItem>
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground" data-test="sidebar-menu-button">
                            <UserInfo user={user} />
                            <ChevronsUpDown className="ml-auto size-4" />
                        </SidebarMenuButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg" side={isMobile ? 'bottom' : state === 'collapsed' ? 'left' : 'bottom'} align="end" sideOffset={4}>
                        <UserMenuContent user={user} />
                    </DropdownMenuContent>
                </DropdownMenu>
            </SidebarMenuItem>
        </SidebarMenu>
    );
}
