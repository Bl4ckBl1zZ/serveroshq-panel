/** resources/js/components/NavFooter.vue */
import { SidebarGroup, SidebarGroupContent, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/ui/components/ui/sidebar';
import { toUrl } from '@/ui/lib/utils';
import type { NavItem } from '@/ui/types';

export default function NavFooter({ items, className }: { items: NavItem[]; className?: string }) {
    return (
        <SidebarGroup className={`group-data-[collapsible=icon]:p-0 ${className || ''}`}>
            <SidebarGroupContent>
                <SidebarMenu>
                    {items.map((item) => (
                        <SidebarMenuItem key={item.title}>
                            <SidebarMenuButton className="text-neutral-600 hover:text-neutral-800 dark:text-neutral-300 dark:hover:text-neutral-100" asChild>
                                <a href={toUrl(item.href)} target="_blank" rel="noopener noreferrer">
                                    {item.icon ? <item.icon /> : null}
                                    <span>{item.title}</span>
                                </a>
                            </SidebarMenuButton>
                        </SidebarMenuItem>
                    ))}
                </SidebarMenu>
            </SidebarGroupContent>
        </SidebarGroup>
    );
}
