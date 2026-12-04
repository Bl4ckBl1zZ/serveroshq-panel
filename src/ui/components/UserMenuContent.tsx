/** resources/js/components/UserMenuContent.vue */
import type { ReactNode } from 'react';
import UserInfo from '@/ui/components/UserInfo';
import { DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from '@/ui/components/ui/dropdown-menu';
import { trans } from '@/ui/lib/i18n';
import { Link, router } from '@/ui/lib/inertia';
import { SolarLogOut as LogOut, SolarSettings as Settings } from '@/ui/lib/solarIcons';
import { logout } from '@/ui/routes';
import { edit } from '@/ui/routes/profile';
import type { User } from '@/ui/types';

export default function UserMenuContent({ user, children }: { user: User; children?: ReactNode }) {
    const handleLogout = () => {
        router.flushAll();
    };

    return (
        <>
            <DropdownMenuLabel className="p-0 font-normal">
                <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                    <UserInfo user={user} showEmail={true} />
                </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
                <DropdownMenuItem asChild>
                    <Link className="block w-full cursor-pointer" href={edit.url()} prefetch>
                        <Settings className="mr-2 h-4 w-4" />
                        {trans('Settings') + ' '}
                    </Link>
                </DropdownMenuItem>
            </DropdownMenuGroup>
            {children}
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
                <Link className="block w-full cursor-pointer" href={logout.url()} method="post" onClick={handleLogout} as="button" data-test="logout-button">
                    <LogOut className="mr-2 h-4 w-4" />
                    {trans('Log out') + ' '}
                </Link>
            </DropdownMenuItem>
        </>
    );
}
