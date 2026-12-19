/** resources/js/components/projects/NodeMenuItems.vue */
import { ArrowUpRight, SlidersHorizontal, Trash2, X } from 'lucide-react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import { DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from '@/ui/components/ui/dropdown-menu';
import { trans } from '@/ui/lib/i18n';
import { nodeLogo } from './format';
import type { NodeLink, ProjectNode } from './types';

export default function NodeMenuItems({
    node,
    unlinked,
    links,
    onOpen,
    onSettings,
    onConnect,
    onDisconnect,
    onRemove,
    onDelete,
}: {
    node: ProjectNode;
    unlinked: ProjectNode[];
    links: NodeLink[];
    onOpen?: () => void;
    onSettings?: () => void;
    onConnect?: (resource: ProjectNode) => void;
    onDisconnect?: (link: NodeLink['link']) => void;
    onRemove?: () => void;
    onDelete?: () => void;
}) {
    return (
        <>
            {node.href ? (
                <DropdownMenuItem onSelect={() => onOpen?.()}>
                    <ArrowUpRight className="size-4" strokeWidth={1.75} />
                    {trans('Open')}
                </DropdownMenuItem>
            ) : null}
            {node.kind === 'app' ? (
                <DropdownMenuItem onSelect={() => onSettings?.()}>
                    <SlidersHorizontal className="size-4" strokeWidth={1.75} />
                    {trans('Settings…')}
                </DropdownMenuItem>
            ) : null}
            {node.href || node.kind === 'app' ? <DropdownMenuSeparator /> : null}
            {node.kind === 'app' && unlinked.length ? (
                <>
                    <DropdownMenuLabel className="text-xs font-normal text-fg-muted">{trans('Connect to')}</DropdownMenuLabel>
                    {unlinked.map((resource) => (
                        <DropdownMenuItem key={resource.id} onSelect={() => onConnect?.(resource)}>
                            <BrandLogo name={nodeLogo(resource)} src={resource.icon} />
                            {resource.name}
                        </DropdownMenuItem>
                    ))}
                </>
            ) : null}
            {links.length ? (
                <>
                    <DropdownMenuLabel className="text-xs font-normal text-fg-muted">{trans('Disconnect')}</DropdownMenuLabel>
                    {links.map((item) => (
                        <DropdownMenuItem key={item.link.id} onSelect={() => onDisconnect?.(item.link)}>
                            <X className="size-4" strokeWidth={1.75} />
                            {item.other?.name}
                        </DropdownMenuItem>
                    ))}
                </>
            ) : null}
            {links.length || (node.kind === 'app' && unlinked.length) ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem onSelect={() => onRemove?.()}>
                <X className="size-4" strokeWidth={1.75} />
                {trans('Take out of the project')}
            </DropdownMenuItem>
            <DropdownMenuItem className="text-status-down focus:bg-status-down/10 focus:text-status-down" onSelect={() => onDelete?.()}>
                <Trash2 className="size-4 text-current" strokeWidth={1.75} />
                {trans('Delete…')}
            </DropdownMenuItem>
        </>
    );
}
