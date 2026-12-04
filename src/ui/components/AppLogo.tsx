/** resources/js/components/AppLogo.vue */
import AppLogoIcon from '@/ui/components/AppLogoIcon';
import { usePage } from '@/ui/lib/inertia';
import type { SharedProps } from '@/ui/types';

export default function AppLogo() {
    const name = usePage<SharedProps>().props.name;

    return (
        <>
            <div className="flex aspect-square size-8 items-center justify-center rounded-md bg-sidebar-primary text-sidebar-primary-foreground">
                <AppLogoIcon className="size-5 fill-current text-white dark:text-black" />
            </div>
            <div className="ml-1 grid flex-1 text-left text-sm">
                <span className="mb-0.5 truncate leading-tight font-semibold">{name}</span>
            </div>
        </>
    );
}
