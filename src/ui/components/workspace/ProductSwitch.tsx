/** resources/js/components/workspace/ProductSwitch.vue */
import AgentsIcon from '@/ui/components/icons/AgentsIcon';
import ServersIcon from '@/ui/components/icons/ServersIcon';
import { trans } from '@/ui/lib/i18n';
import { Link, usePage } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import { home } from '@/ui/routes/workspace';
import agentsRoutes from '@/ui/routes/workspace/agents';

// ServerOS has two sides that work like two products: managing servers,
// and agents. Both sidebars carry this switch in the same place, so going
// between them feels like turning a page, not leaving.
export default function ProductSwitch({ className }: { className?: string }) {
    const page = usePage<{
        agentsPreview?: boolean;
        workspace: { slug: string };
    }>();

    const inAgents = page.component.startsWith('workspace/Agent');

    const sides = [
        {
            key: 'servers',
            label: 'Servers',
            href: onWorkspace({ url: home.url(page.props.workspace.slug), method: 'get' }).url,
            on: !inAgents,
        },
        {
            key: 'agents',
            label: 'Agents',
            href: onWorkspace({ url: agentsRoutes.index.url(page.props.workspace.slug), method: 'get' }).url,
            on: inAgents,
        },
    ];

    if (!page.props.agentsPreview) {
        return null;
    }

    return (
        <nav className={cn('grid grid-cols-2 gap-0.5 rounded-[10px] bg-(--ds-hover) p-[3px]', className)} aria-label={trans('ServerOS')}>
            {sides.map((side) => (
                <Link
                    key={side.key}
                    href={side.href}
                    className={cn(
                        'flex h-7 items-center justify-center gap-1.5 rounded-[7px] text-[13px]/4 font-medium transition-[background-color,color,box-shadow] duration-200 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-(--ds-ring)',
                        side.on ? 'bg-(--ds-frame) text-(--ds-text) shadow-[0_1px_2px_rgb(0_0_0/.12),0_0_0_0.5px_var(--ds-border)]' : 'text-(--ds-text-muted) hover:text-(--ds-text)',
                    )}
                    aria-current={side.on ? 'page' : undefined}
                >
                    {side.key === 'servers' ? <ServersIcon className="size-[15px] shrink-0" /> : <AgentsIcon className="size-[15px] shrink-0" />}
                    {trans(side.label)}
                </Link>
            ))}
        </nav>
    );
}
