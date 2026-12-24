/** resources/js/components/projects/ResourceApps.vue */
import { ChevronDown } from 'lucide-react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import LogoStack from '@/ui/components/dash/LogoStack';
import { Popover, PopoverContent, PopoverTrigger } from '@/ui/components/ui/popover';
import { trans } from '@/ui/lib/i18n';
import { Link } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { nodeLogo } from './format';
import type { NodeLink } from './types';

const item = 'flex items-center gap-2 rounded-[7px] px-2 py-1.5';

/** The apps that use a resource: one by name, several as a count that opens the full list. */
export default function ResourceApps({ name, links }: { name: string; links: NodeLink[] }) {
    const apps = links.flatMap(({ other }) => other ?? []);

    if (!apps.length) return <span className="text-[13px]/5 text-fg-faint">–</span>;

    if (apps.length === 1) {
        return (
            <span className="flex items-center gap-1.5 pr-3 text-[13px]/5">
                <span className="shrink-0 whitespace-nowrap text-fg-tertiary">{trans('Used by')}</span>
                <BrandLogo name={nodeLogo(apps[0])} src={apps[0].icon} />
                <span className="truncate font-medium text-fg-secondary sm:w-0 sm:grow" title={apps[0].name}>
                    {apps[0].name}
                </span>
            </span>
        );
    }

    return (
        <Popover>
            <PopoverTrigger className="group flex h-8 cursor-pointer items-center gap-1.5 rounded-[7px] px-1.5 text-[13px]/5 font-medium whitespace-nowrap text-fg-secondary hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-(--ds-ring) data-[state=open]:bg-surface-hover">
                <span className="sr-only">{name} </span>
                <span className="flex shrink-0" aria-hidden="true">
                    <LogoStack names={apps.map(nodeLogo)} icons={apps.map((app) => app.icon)} />
                </span>
                {trans('Used by :count apps', { count: String(apps.length) })}
                <ChevronDown className="size-3.5 shrink-0 text-fg-tertiary group-data-[state=open]:rotate-180" strokeWidth={1.75} aria-hidden="true" />
            </PopoverTrigger>
            <PopoverContent
                align="start"
                sideOffset={4}
                collisionPadding={12}
                className="ds-modal z-50 max-h-[min(18rem,var(--reka-popover-content-available-height))] w-[min(17rem,calc(100vw-1.5rem))] overflow-y-auto p-1 font-ui text-[13px]/5 text-(--ds-text)"
            >
                <ul tabIndex={apps.some((app) => app.href) ? undefined : 0}>
                    {apps.map((app) => {
                        const content = (
                            <>
                                <BrandLogo name={nodeLogo(app)} src={app.icon} titled={false} />
                                <span className="wrap-anywhere">{app.name}</span>
                            </>
                        );

                        return (
                            <li key={app.id}>
                                {app.href ? (
                                    <Link href={app.href} className={cn(item, 'hover:bg-(--ds-hover) focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-(--ds-ring)')}>
                                        {content}
                                    </Link>
                                ) : (
                                    <span className={item}>{content}</span>
                                )}
                            </li>
                        );
                    })}
                </ul>
            </PopoverContent>
        </Popover>
    );
}
