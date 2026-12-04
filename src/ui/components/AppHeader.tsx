/** resources/js/components/AppHeader.vue */
import { Menu, Search } from 'lucide-react';
import AppLogo from '@/ui/components/AppLogo';
import AppLogoIcon from '@/ui/components/AppLogoIcon';
import Breadcrumbs from '@/ui/components/Breadcrumbs';
import UserMenuContent from '@/ui/components/UserMenuContent';
import { Avatar, AvatarFallback, AvatarImage } from '@/ui/components/ui/avatar';
import { Button } from '@/ui/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { NavigationMenu, NavigationMenuItem, NavigationMenuList, navigationMenuTriggerStyle } from '@/ui/components/ui/navigation-menu';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/ui/components/ui/sheet';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/ui/components/ui/tooltip';
import { useCurrentUrl } from '@/ui/composables/useCurrentUrl';
import { getInitials } from '@/ui/composables/useInitials';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { SolarBookOpen as BookOpen, SolarFolder as Folder, SolarLayoutGrid as LayoutGrid } from '@/ui/lib/solarIcons';
import { cn, toUrl } from '@/ui/lib/utils';
import { dashboard } from '@/ui/routes';
import type { BreadcrumbItem, NavItem, SharedProps } from '@/ui/types';

export default function AppHeader({ breadcrumbs = [] }: { breadcrumbs?: BreadcrumbItem[] }) {
    const page = usePage<SharedProps>();
    const auth = page.props.auth;
    const { isCurrentUrl, whenCurrentUrl } = useCurrentUrl();

    const activeItemStyles = 'text-neutral-900 dark:bg-neutral-800 dark:text-neutral-100';

    const mainNavItems: NavItem[] = [
        {
            title: trans('Dashboard'),
            href: dashboard(),
            icon: LayoutGrid,
        },
    ];

    const rightNavItems: NavItem[] = [
        {
            title: trans('Repository'),
            href: 'https://github.com/laravel/vue-starter-kit',
            icon: Folder,
        },
        {
            title: trans('Documentation'),
            href: 'https://laravel.com/docs/starter-kits#vue',
            icon: BookOpen,
        },
    ];

    return (
        <div>
            <div className="border-b border-sidebar-border/80">
                <div className="mx-auto flex h-16 items-center px-4 md:max-w-7xl">
                    <div className="lg:hidden">
                        <Sheet>
                            <SheetTrigger asChild>
                                <Button variant="ghost" size="icon" className="mr-2 h-9 w-9">
                                    <Menu className="h-5 w-5" />
                                </Button>
                            </SheetTrigger>
                            <SheetContent side="left" className="w-[300px] p-6">
                                <SheetTitle className="sr-only">{trans('Navigation menu')}</SheetTitle>
                                <SheetHeader className="flex justify-start text-left">
                                    <AppLogoIcon className="size-6 fill-current text-black dark:text-white" />
                                </SheetHeader>
                                <div className="flex h-full flex-1 flex-col justify-between space-y-4 py-6">
                                    <nav className="-mx-3 space-y-1">
                                        {mainNavItems.map((item) => (
                                            <Link key={item.title} href={toUrl(item.href)} className={cn('flex items-center gap-x-3 rounded-lg px-3 py-2 text-sm font-medium hover:bg-accent', whenCurrentUrl(toUrl(item.href), activeItemStyles))}>
                                                {item.icon ? <item.icon className="h-5 w-5" /> : null}
                                                {item.title}
                                            </Link>
                                        ))}
                                    </nav>
                                    <div className="flex flex-col space-y-4">
                                        {rightNavItems.map((item) => (
                                            <a key={item.title} href={toUrl(item.href)} target="_blank" rel="noopener noreferrer" className="flex items-center space-x-2 text-sm font-medium">
                                                {item.icon ? <item.icon className="h-5 w-5" /> : null}
                                                <span>{item.title}</span>
                                            </a>
                                        ))}
                                    </div>
                                </div>
                            </SheetContent>
                        </Sheet>
                    </div>

                    <Link href={dashboard.url()} className="flex items-center gap-x-2">
                        <AppLogo />
                    </Link>

                    <div className="hidden h-full lg:flex lg:flex-1">
                        <NavigationMenu className="ml-10 flex h-full items-stretch">
                            <NavigationMenuList className="flex h-full items-stretch space-x-2">
                                {mainNavItems.map((item, index) => (
                                    <NavigationMenuItem key={index} className="relative flex h-full items-center">
                                        <Link className={cn(navigationMenuTriggerStyle(), whenCurrentUrl(toUrl(item.href), activeItemStyles), 'h-9 cursor-pointer px-3')} href={toUrl(item.href)}>
                                            {item.icon ? <item.icon className="mr-2 h-4 w-4" /> : null}
                                            {item.title}
                                        </Link>
                                        {isCurrentUrl(toUrl(item.href)) ? <div className="absolute bottom-0 left-0 h-0.5 w-full translate-y-px bg-black dark:bg-white"></div> : null}
                                    </NavigationMenuItem>
                                ))}
                            </NavigationMenuList>
                        </NavigationMenu>
                    </div>

                    <div className="ml-auto flex items-center space-x-2">
                        <div className="relative flex items-center space-x-1">
                            <Button variant="ghost" size="icon" className="group h-9 w-9 cursor-pointer">
                                <Search className="size-5 opacity-80 group-hover:opacity-100" />
                            </Button>

                            <div className="hidden space-x-1 lg:flex">
                                {rightNavItems.map((item) => (
                                    <TooltipProvider key={item.title} delayDuration={0}>
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <Button variant="ghost" size="icon" asChild className="group h-9 w-9 cursor-pointer">
                                                    <a href={toUrl(item.href)} target="_blank" rel="noopener noreferrer">
                                                        <span className="sr-only">{item.title}</span>
                                                        {item.icon ? <item.icon className="size-5 opacity-80 group-hover:opacity-100" /> : null}
                                                    </a>
                                                </Button>
                                            </TooltipTrigger>
                                            <TooltipContent>
                                                <p>{item.title}</p>
                                            </TooltipContent>
                                        </Tooltip>
                                    </TooltipProvider>
                                ))}
                            </div>
                        </div>

                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button variant="ghost" size="icon" className="relative size-10 w-auto rounded-full p-1 focus-within:ring-2 focus-within:ring-primary">
                                    <Avatar className="size-8 overflow-hidden rounded-full">
                                        {auth.user.avatar ? <AvatarImage src={auth.user.avatar} alt={auth.user.name} /> : null}
                                        <AvatarFallback className="rounded-lg bg-neutral-200 font-semibold text-black dark:bg-neutral-700 dark:text-white">{getInitials(auth.user?.name)}</AvatarFallback>
                                    </Avatar>
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className="w-56">
                                <UserMenuContent user={auth.user} />
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </div>
                </div>
            </div>

            {breadcrumbs.length > 1 ? (
                <div className="flex w-full border-b border-sidebar-border/70">
                    <div className="mx-auto flex h-12 w-full items-center justify-start px-4 text-neutral-500 md:max-w-7xl">
                        <Breadcrumbs breadcrumbs={breadcrumbs} />
                    </div>
                </div>
            ) : null}
        </div>
    );
}
