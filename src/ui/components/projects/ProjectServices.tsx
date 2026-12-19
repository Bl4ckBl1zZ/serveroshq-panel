/** resources/js/components/projects/ProjectServices.vue */
import { Fragment } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import StatusBadge from '@/ui/components/dash/StatusBadge';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { trans } from '@/ui/lib/i18n';
import { Link, router } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { ago, kindLabels, linkSettings, nodeLogo, nodeSoftware } from './format';
import NodeMenuItems from './NodeMenuItems';
import type { Member, NodeLink, ProjectLink, ProjectNode } from './types';

const head = 'p-0 text-left text-[12px]/4 font-medium whitespace-nowrap text-fg-tertiary';
const pill = 'rounded-[5px] border-[0.5px] border-[#dcdcdc] bg-[#f4f4f4] px-1.5 py-0.5 font-ui-mono text-[10.5px]/4 whitespace-nowrap dark:border-[#323232] dark:bg-[#202020]';

export default function ProjectServices({
    nodes,
    links,
    members,
    canManage = false,
    onSettings,
    onConnect,
    onDisconnect,
    onRemove,
    onDelete,
}: {
    nodes: ProjectNode[];
    links: ProjectLink[];
    members: Member[];
    canManage?: boolean;
    onSettings?: (node: ProjectNode) => void;
    onConnect?: (app: ProjectNode, resource: ProjectNode) => void;
    onDisconnect?: (link: ProjectLink) => void;
    onRemove?: (node: ProjectNode) => void;
    onDelete?: (node: ProjectNode) => void;
}) {
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const rows = [...nodes].sort((a, b) => Number(b.kind === 'app') - Number(a.kind === 'app') || a.id - b.id);

    function linksOf(node: ProjectNode): NodeLink[] {
        return links
            .filter((l) => (node.kind === 'app' ? l.app === node.id : l.resource === node.id))
            .map((link) => ({
                link,
                other: nodeById.get(node.kind === 'app' ? link.resource : link.app),
            }));
    }

    function unlinked(app: ProjectNode): ProjectNode[] {
        if (app.kind !== 'app') return [];
        const used = new Set(links.filter((l) => l.app === app.id).map((l) => l.resource));

        return nodes.filter((r) => r.kind !== 'app' && !used.has(r.id));
    }

    function address(node: ProjectNode): string | null {
        const member = members.find((m) => m.machine === node.machine.id);
        if (!member) return null;

        return node.port ? `${member.address}:${node.port}` : member.address;
    }

    function setting(link: ProjectLink): string {
        const resource = nodeById.get(link.resource);

        return link.env[0] ?? (resource?.template ? linkSettings[resource.template] : null) ?? resource?.name ?? '';
    }

    function sub(node: ProjectNode): string {
        const software = nodeSoftware(node);
        if (!node.data) return software;
        const data =
            node.data.state === 'copied'
                ? trans('Data copied :when', { when: ago(node.data.at) })
                : node.data.state === 'copying'
                  ? trans('Copying data…')
                  : node.data.state === 'waiting'
                    ? trans('Data copy waiting')
                    : trans('Couldn’t copy data');

        return `${software} · ${data}`;
    }

    return (
        <div className="overflow-x-auto rounded-[10px] border-[0.5px] border-edge-card bg-surface-main shadow-card">
            <table className="w-full min-w-[1000px] border-separate border-spacing-0">
                <thead>
                    <tr className="h-9 bg-[#f6f6f6] dark:bg-[#1b1b1b] [&>th]:border-b-[0.5px] [&>th]:border-edge-tabs">
                        <th className={cn(head, 'w-[266px] pl-4')}>{trans('Service')}</th>
                        <th className={cn(head, 'w-[110px]')}>{trans('Kind')}</th>
                        <th className={cn(head, 'w-[170px]')}>{trans('Machine')}</th>
                        <th className={cn(head, 'w-[180px]')}>{trans('Private address')}</th>
                        <th className={cn(head, 'w-[270px]')}>{trans('Connected to')}</th>
                        <th className={cn(head, 'pr-3')}>{trans('Status')}</th>
                    </tr>
                </thead>
                <tbody>
                    {rows.map((node) => {
                        const nodeLinks = linksOf(node);
                        const nameClass = cn('truncate text-[13px]/[18px] font-medium tracking-[-0.01em] text-fg-primary', node.href && 'hover:underline hover:underline-offset-4');

                        return (
                            <tr key={node.id} className="h-12 transition-colors hover:bg-surface-hover [&:last-child>td]:border-b-0 [&>td]:border-b-[0.5px] [&>td]:border-edge-tabs">
                                <td className="p-0 pl-4">
                                    <div className="flex items-center gap-2 pr-3">
                                        <span className="flex size-7 shrink-0 items-center justify-center rounded-[7px] border-[0.5px] border-[#e0e0e0] bg-[#f4f4f4] dark:border-[#353535] dark:bg-[#232323]">
                                            <BrandLogo name={nodeLogo(node)} src={node.icon} />
                                        </span>
                                        <span className="flex min-w-0 flex-col">
                                            {node.href ? (
                                                <Link href={node.href} className={nameClass}>
                                                    {node.name}
                                                </Link>
                                            ) : (
                                                <span className={nameClass}>{node.name}</span>
                                            )}
                                            <span className={cn('truncate text-[12px]/4 tracking-[-0.005em]', node.data?.state === 'failed' ? 'text-status-down' : 'text-fg-tertiary')} title={node.data?.error ?? undefined} suppressHydrationWarning>
                                                {sub(node)}
                                            </span>
                                        </span>
                                    </div>
                                </td>
                                <td className="p-0">
                                    <span className="inline-flex rounded-full border-[0.5px] border-[#dcdcdc] bg-[#f4f4f4] px-2 py-0.5 text-[12px]/4 font-medium tracking-[-0.005em] whitespace-nowrap text-fg-secondary dark:border-[#323232] dark:bg-[#202020]">
                                        {trans(kindLabels[node.kind])}
                                    </span>
                                </td>
                                <td className="p-0">
                                    <span className="flex items-center gap-2 pr-3">
                                        <BrandLogo name={node.machine.provider} fallback={false} />
                                        <span className="truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-secondary">{node.machine.name}</span>
                                    </span>
                                </td>
                                <td className="p-0">
                                    <span className={cn('font-ui-mono text-[12px]/4 whitespace-nowrap', address(node) ? 'text-fg-tertiary' : 'text-fg-faint')}>{address(node) ?? '–'}</span>
                                </td>
                                <td className="p-0">
                                    {node.kind === 'app' ? (
                                        <span className="flex items-center gap-1.5 pr-3">
                                            {nodeLinks.map((item) => (
                                                <span
                                                    key={item.link.id}
                                                    className={cn(
                                                        pill,
                                                        item.link.state === 'failed'
                                                            ? 'text-status-down'
                                                            : item.link.state === 'pending'
                                                              ? 'text-status-deploying'
                                                              : item.link.note
                                                                ? 'text-status-deploying'
                                                                : 'text-fg-tertiary',
                                                    )}
                                                    title={
                                                        item.link.error ??
                                                        item.link.note ??
                                                        (item.other
                                                            ? trans('From :name', {
                                                                  name: item.other.name,
                                                              })
                                                            : undefined)
                                                    }
                                                >
                                                    {setting(item.link)}
                                                </span>
                                            ))}
                                            {nodeLinks
                                                .filter((item) => item.link.note)
                                                .map((item) => (
                                                    <span key={'note-' + item.link.id} className="w-0 min-w-0 flex-1 truncate text-[12px]/4 text-status-deploying" title={item.link.note ?? undefined}>
                                                        {item.link.note}
                                                    </span>
                                                ))}
                                            {!nodeLinks.length ? <span className="text-[13px]/5 text-fg-faint">–</span> : null}
                                        </span>
                                    ) : (
                                        <span className="flex items-center gap-1.5 pr-3">
                                            {nodeLinks.length ? (
                                                <>
                                                    <span className="text-[13px]/5 tracking-[-0.005em] text-fg-tertiary">{trans('Used by')}</span>
                                                    {nodeLinks.map((item) => (
                                                        <Fragment key={item.link.id}>
                                                            {item.other ? <BrandLogo name={nodeLogo(item.other)} src={item.other.icon} /> : null}
                                                            <span className="truncate text-[13px]/5 font-medium tracking-[-0.01em] text-fg-secondary">{item.other?.name}</span>
                                                        </Fragment>
                                                    ))}
                                                </>
                                            ) : (
                                                <span className="text-[13px]/5 text-fg-faint">–</span>
                                            )}
                                        </span>
                                    )}
                                </td>
                                <td className="p-0 pr-3">
                                    <span className="flex items-center gap-2">
                                        <StatusBadge status={node.state} />
                                        <span className="grow" />
                                        {canManage ? (
                                            <DropdownMenu>
                                                <DropdownMenuTrigger asChild>
                                                    <button
                                                        type="button"
                                                        className="flex h-6 w-7 cursor-pointer items-center justify-center rounded-[6px] text-[14px]/4 font-medium text-fg-faint transition-colors hover:bg-surface-hover hover:text-fg-secondary focus-visible:outline-2 focus-visible:outline-(--ds-ring) data-[state=open]:text-fg-secondary"
                                                        aria-label={trans('Options for :name', {
                                                            name: node.name,
                                                        })}
                                                    >
                                                        ···
                                                    </button>
                                                </DropdownMenuTrigger>
                                                <DropdownMenuContent className="ds-modal min-w-52 font-ui" align="end">
                                                    <NodeMenuItems
                                                        node={node}
                                                        unlinked={unlinked(node)}
                                                        links={nodeLinks}
                                                        onOpen={() => {
                                                            if (node.href) router.visit(node.href);
                                                        }}
                                                        onSettings={() => onSettings?.(node)}
                                                        onConnect={(r) => onConnect?.(node, r)}
                                                        onDisconnect={(l) => onDisconnect?.(l)}
                                                        onRemove={() => onRemove?.(node)}
                                                        onDelete={() => onDelete?.(node)}
                                                    />
                                                </DropdownMenuContent>
                                            </DropdownMenu>
                                        ) : null}
                                    </span>
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}
