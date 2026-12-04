/** resources/js/components/UserInfo.vue */
import { Avatar, AvatarFallback, AvatarImage } from '@/ui/components/ui/avatar';
import { useInitials } from '@/ui/composables/useInitials';
import type { User } from '@/ui/types';

export default function UserInfo({ user, showEmail = false }: { user: User; showEmail?: boolean }) {
    const { getInitials } = useInitials();

    const showAvatar = user.avatar && user.avatar !== '';

    return (
        <>
            <Avatar className="h-8 w-8 overflow-hidden rounded-lg">
                {showAvatar ? <AvatarImage src={user.avatar!} alt={user.name} /> : null}
                <AvatarFallback className="rounded-lg text-black dark:text-white">{getInitials(user.name)}</AvatarFallback>
            </Avatar>

            <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium">{user.name}</span>
                {showEmail ? <span className="truncate text-xs text-muted-foreground">{user.email}</span> : null}
            </div>
        </>
    );
}
