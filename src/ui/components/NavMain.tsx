/** resources/js/components/NavMain.vue */
import { SidebarGroup, SidebarGroupLabel, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/ui/components/ui/sidebar';
import { useCurrentUrl } from '@/ui/composables/useCurrentUrl';
import { trans } from '@/ui/lib/i18n';
import { toUrl } from '@/ui/lib/utils';
import { Link } from '@/ui/lib/inertia';
import type { NavItem } from '@/ui/types';

export default function NavMain({ items }: { items: NavItem[] }) {
    const { isCurrentUrl } = useCurrentUrl();

    return (
        <SidebarGroup className="px-2 py-0">
            <SidebarGroupLabel>{trans('Platform')}</SidebarGroupLabel>
            <SidebarMenu>
                {items.map((item) => (
                    <SidebarMenuItem key={item.title}>
                        <SidebarMenuButton asChild isActive={isCurrentUrl(toUrl(item.href))} tooltip={item.title}>
                            <Link href={toUrl(item.href)}>
                                {item.icon ? <item.icon /> : null}
                                <span>{item.title}</span>
                            </Link>
                        </SidebarMenuButton>
                    </SidebarMenuItem>
                ))}
            </SidebarMenu>
        </SidebarGroup>
    );
}
