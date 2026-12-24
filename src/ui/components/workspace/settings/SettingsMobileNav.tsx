/** resources/js/components/workspace/settings/SettingsMobileNav.vue */
import SettingsNavIcon from '@/ui/components/workspace/settings/SettingsNavIcon';
import { prefetchProps, type Group } from '@/ui/components/workspace/settingsNav';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';

export default function SettingsMobileNav({ groups, className }: { groups: Group[]; className?: string }) {
    const links = groups.filter((group) => group.inSidebar).flatMap((group) => group.items);

    return (
        <nav aria-label={trans('Settings')} className={cn('-mx-5 overflow-x-auto border-b-[0.5px] border-edge px-5 sm:-mx-10 sm:px-10', className)}>
            <div className="flex h-11 items-center gap-0.5">
                {links.map((link) => (
                    <Link
                        key={link.href}
                        href={link.href}
                        {...prefetchProps(link)}
                        className={cn(
                            'flex h-[30px] shrink-0 items-center gap-2 rounded-[8px] px-2.5 text-[13px]/5 tracking-[-0.01em] whitespace-nowrap focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)',
                            link.current ? 'bg-surface-raised font-medium text-fg-primary' : 'text-fg-tertiary hover:bg-surface-hover hover:text-fg-secondary',
                        )}
                        aria-current={link.current ? 'page' : undefined}
                    >
                        <SettingsNavIcon icon={link.icon} size={16} className="text-fg-tertiary" />
                        {link.label}
                    </Link>
                ))}
            </div>
        </nav>
    );
}
