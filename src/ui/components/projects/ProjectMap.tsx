/** resources/js/components/projects/ProjectMap.vue */
import { DatabaseBackup, Plus } from 'lucide-react';
import { useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent, Ref } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import DashButton from '@/ui/components/dash/DashButton';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/ui/components/ui/dropdown-menu';
import { trans } from '@/ui/lib/i18n';
import { Link, router } from '@/ui/lib/inertia';
import { cn } from '@/ui/lib/utils';
import { ago, kindLabels, linkSettings, nodeLogo, nodeSoftware, softwareName, statusColours } from './format';
import NodeMenuItems from './NodeMenuItems';
import type { MachineGroup, NodeKind, NodeLink, ProjectLink, ProjectNode } from './types';

export type ProjectMapHandle = { fit: () => void };

type Wire = {
    id: number;
    d: string;
    state: ProjectLink['state'];
    from: { x: number; y: number };
    to: { x: number; y: number };
    label: string;
    labelAt: { x: number; y: number };
    start: boolean;
    error: string | null;
};

type Box = {
    left: number;
    top: number;
    right: number;
    bottom: number;
    cx: number;
    cy: number;
};

type Side = 'left' | 'right' | 'top' | 'bottom';
type Route = 'straight' | 'bracket';

const memberDot: Record<string, string> = {
    pending: 'bg-status-deploying animate-pulse',
    failed: 'bg-status-down',
    offline: 'bg-status-stopped',
};

const control =
    'flex h-6 cursor-pointer items-center justify-center rounded-[6px] border-[0.5px] border-edge-control bg-white px-2 text-[12px]/4 font-medium text-fg-tertiary transition-colors hover:text-fg-primary disabled:cursor-default disabled:opacity-50 dark:bg-[#1d1d1d]';
const card =
    'flex h-[60px] w-[228px] items-center gap-2.5 rounded-[10px] border-[0.5px] border-[#dcdcdc] bg-white px-3 text-left shadow-[0_3px_4px_-2px_rgb(0_0_0/0.12),0_1px_2px_rgb(0_0_0/0.12)] transition-colors dark:border-[#323232] dark:bg-[#1e1e1e] dark:shadow-[0_3px_4px_-2px_rgb(0_0_0/0.4),0_1px_2px_rgb(0_0_0/0.5)]';
const ghost =
    'flex h-[60px] w-[228px] cursor-pointer items-center justify-center gap-1.5 rounded-[10px] border border-dashed border-edge-strong text-[13px]/5 font-medium text-fg-muted transition-colors hover:border-edge-tile hover:text-fg-secondary disabled:pointer-events-none disabled:opacity-50';

export default function ProjectMap({
    groups,
    links,
    canManage = false,
    busy = false,
    resourceKinds = [],
    canDeploy = true,
    emptyTitle,
    onSettings,
    onConnect,
    onDisconnect,
    onRemove,
    onDelete,
    onAddApp,
    onAddExisting,
    onAddResource,
    ref,
    className,
}: {
    groups: MachineGroup[];
    links: ProjectLink[];
    canManage?: boolean;
    busy?: boolean;
    resourceKinds?: { kind: Exclude<NodeKind, 'app'>; template: string }[];
    canDeploy?: boolean;
    emptyTitle: string;
    onSettings?: (node: ProjectNode) => void;
    onConnect?: (app: ProjectNode, resource: ProjectNode) => void;
    onDisconnect?: (link: ProjectLink) => void;
    onRemove?: (node: ProjectNode) => void;
    onDelete?: (node: ProjectNode) => void;
    onAddApp?: () => void;
    onAddExisting?: () => void;
    onAddResource?: (kind: Exclude<NodeKind, 'app'>) => void;
    ref?: Ref<ProjectMapHandle | null>;
    className?: string;
}) {
    const nodes = groups.flatMap((g) => g.nodes);
    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const left = groups.filter((g) => g.nodes.some((n) => n.kind === 'app'));
    const right = groups.filter((g) => !g.nodes.some((n) => n.kind === 'app'));
    const resources = nodes.filter((n) => n.kind !== 'app');

    const summary = trans(':services on :machines', {
        services: nodes.length === 1 ? trans('1 service') : trans(':count services', { count: String(nodes.length) }),
        machines: groups.length === 1 ? trans('1 machine') : trans(':count machines', { count: String(groups.length) }),
    });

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

        return resources.filter((r) => !used.has(r.id));
    }

    function linked(a: ProjectNode, b: ProjectNode): boolean {
        return links.some((l) => (l.app === a.id && l.resource === b.id) || (l.app === b.id && l.resource === a.id));
    }

    function gapBefore(group: MachineGroup, index: number): string | undefined {
        if (index === 0) return undefined;

        return linked(group.nodes[index - 1], group.nodes[index]) ? '54px' : '16px';
    }

    function sub(node: ProjectNode): string {
        const software = nodeSoftware(node);
        if (node.kind === 'app') {
            return node.domain ? `${software} · ${node.domain}` : software;
        }

        return node.port ? `${software} · :${node.port}` : software;
    }

    function stateLabel(node: ProjectNode): string {
        const labels = {
            live: 'Running',
            deploying: 'Deploying',
            pending: 'Starting',
            stopped: 'Stopped',
            down: 'Its deploy failed',
        } as const;

        return trans(labels[node.state]);
    }

    function dataLabel(node: ProjectNode): string {
        if (!node.data) return '';
        if (node.data.state === 'copied') {
            return trans('Data copied :when', { when: ago(node.data.at) });
        }
        if (node.data.state === 'copying') return trans('Copying data…');
        if (node.data.state === 'waiting') return trans('Data copy waiting');

        return node.data.error ?? trans('Couldn’t copy data');
    }

    function memberTitle(group: MachineGroup): string | undefined {
        if (!group.member) return undefined;
        const labels = {
            pending: 'Joining',
            up: 'On the network',
            failed: 'Couldn’t join',
            offline: 'Offline',
        } as const;

        return group.member.error ?? trans(labels[group.member.state]);
    }

    const viewport = useRef<HTMLDivElement | null>(null);
    const content = useRef<HTMLDivElement | null>(null);
    const cards = useRef(new Map<number, HTMLElement>());
    const [scale, setScaleState] = useState(1);
    const [offset, setOffsetState] = useState({ x: 0, y: 0 });
    const [natural, setNaturalState] = useState({ width: 0, height: 0 });
    const [wires, setWires] = useState<Wire[]>([]);
    // The latest values for handlers and observers (Vue read the refs).
    const live = useRef({ scale: 1, offset: { x: 0, y: 0 }, natural: { width: 0, height: 0 }, touched: false, groups, links });
    useEffect(() => {
        live.current.groups = groups;
        live.current.links = links;
    });

    function setScale(value: number): void {
        live.current.scale = value;
        setScaleState(value);
    }
    function setOffset(value: { x: number; y: number }): void {
        live.current.offset = value;
        setOffsetState(value);
    }
    function setNatural(value: { width: number; height: number }): void {
        live.current.natural = value;
        setNaturalState(value);
    }

    function cardRef(id: number) {
        return (el: HTMLElement | null) => {
            if (el) cards.current.set(id, el);
            else cards.current.delete(id);
        };
    }

    function box(el: HTMLElement, origin: DOMRect): Box {
        const r = el.getBoundingClientRect();
        const s = live.current.scale;
        const l = (r.left - origin.left) / s;
        const top = (r.top - origin.top) / s;
        const width = r.width / s;
        const height = r.height / s;

        return {
            left: l,
            top,
            right: l + width,
            bottom: top + height,
            cx: l + width / 2,
            cy: top + height / 2,
        };
    }

    function measure(): void {
        const root = content.current;
        if (!root) return;
        const { groups: gs, links: ls } = live.current;
        const byId = new Map(gs.flatMap((g) => g.nodes).map((n) => [n.id, n]));
        const origin = root.getBoundingClientRect();
        setNatural({ width: root.offsetWidth, height: root.offsetHeight });

        const machineOf = new Map(gs.flatMap((g) => g.nodes.map((n) => [n.id, g.id] as const)));
        const plans = ls.flatMap((link) => {
            const appEl = cards.current.get(link.app);
            const resEl = cards.current.get(link.resource);
            if (!appEl || !resEl) return [];
            const a = box(appEl, origin);
            const r = box(resEl, origin);
            let from: Side;
            let to: Side;
            let route: Route = 'straight';
            const group = gs.find((g) => g.id === machineOf.get(link.app));
            const gap = group ? Math.abs(group.nodes.findIndex((n) => n.id === link.app) - group.nodes.findIndex((n) => n.id === link.resource)) : 0;
            if (machineOf.get(link.app) === machineOf.get(link.resource) && gap > 1) {
                [from, to, route] = ['right', 'right', 'bracket'];
            } else if (machineOf.get(link.app) === machineOf.get(link.resource) || (r.left < a.right && r.right > a.left)) {
                [from, to] = r.top >= a.bottom ? ['bottom', 'top'] : ['top', 'bottom'];
            } else {
                [from, to] = r.left >= a.right ? ['right', 'left'] : ['left', 'right'];
            }

            return [{ link, a, r, from, to, route }];
        });

        const spread = new Map<string, number>();
        const ends = (key: (p: (typeof plans)[number]) => string, along: (p: (typeof plans)[number]) => number, tag: string) => {
            const buckets = new Map<string, typeof plans>();
            for (const plan of plans) {
                const k = key(plan);
                buckets.set(k, [...(buckets.get(k) ?? []), plan]);
            }
            for (const bucket of buckets.values()) {
                bucket.sort((p, q) => along(p) - along(q)).forEach((plan, i) => spread.set(`${tag}${plan.link.id}`, (i - (bucket.length - 1) / 2) * 16));
            }
        };
        ends(
            (p) => `${p.link.app}:${p.from}`,
            (p) => (p.from === 'left' || p.from === 'right' ? p.r.cy : p.r.cx),
            'a',
        );
        ends(
            (p) => `${p.link.resource}:${p.to}`,
            (p) => (p.to === 'left' || p.to === 'right' ? p.a.cy : p.a.cx),
            'r',
        );

        const point = (b: Box, side: Side, shift: number) =>
            side === 'left' ? { x: b.left, y: b.cy + shift } : side === 'right' ? { x: b.right, y: b.cy + shift } : side === 'top' ? { x: b.cx + shift, y: b.top } : { x: b.cx + shift, y: b.bottom };

        const ordered = [...plans].sort((p, q) => Number(p.link.state === 'applied') - Number(q.link.state === 'applied'));
        setWires(
            ordered.map(({ link, a, r, from, to, route }) => {
                const p1 = point(a, from, spread.get(`a${link.id}`) ?? 0);
                const p2 = point(r, to, spread.get(`r${link.id}`) ?? 0);
                const horizontal = from === 'left' || from === 'right';
                let d: string;
                let labelAt = { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
                let start = false;
                if (route === 'bracket') {
                    const edge = Math.max(p1.x, p2.x) + 48;
                    d = `M ${p1.x} ${p1.y} C ${edge} ${p1.y} ${edge} ${p2.y} ${p2.x} ${p2.y}`;
                    labelAt = { x: Math.max(p1.x, p2.x) + 42, y: labelAt.y };
                    start = true;
                } else if (horizontal) {
                    const dx = Math.max(24, Math.abs(p2.x - p1.x) * 0.27) * (p2.x >= p1.x ? 1 : -1);
                    d = `M ${p1.x} ${p1.y} C ${p1.x + dx} ${p1.y} ${p2.x - dx} ${p2.y} ${p2.x} ${p2.y}`;
                } else if (Math.abs(p1.x - p2.x) < 0.5) {
                    d = `M ${p1.x} ${p1.y} L ${p2.x} ${p2.y}`;
                } else {
                    const dy = Math.abs(p2.y - p1.y) * 0.4 * (p2.y >= p1.y ? 1 : -1);
                    d = `M ${p1.x} ${p1.y} C ${p1.x} ${p1.y + dy} ${p2.x} ${p2.y - dy} ${p2.x} ${p2.y}`;
                }
                const resource = byId.get(link.resource);

                return {
                    id: link.id,
                    d,
                    state: link.state,
                    from: p1,
                    to: p2,
                    label: link.env[0] ?? (resource?.template ? linkSettings[resource.template] : '') ?? '',
                    labelAt,
                    start,
                    error: link.error,
                };
            }),
        );
    }

    const viewportHeight = Math.min(560, Math.max(279, Math.ceil(natural.height)));

    function centre(): void {
        const el = viewport.current;
        if (!el) return;
        const s = live.current.scale;
        const n = live.current.natural;
        setOffset({
            x: Math.round(Math.max(0, (el.clientWidth - n.width * s) / 2)),
            y: Math.round(Math.max(0, (el.clientHeight - n.height * s) / 2)),
        });
    }

    function fit(): void {
        const el = viewport.current;
        const n = live.current.natural;
        if (!el || !n.width) return;
        setScale(Math.max(0.4, Math.min(1, el.clientWidth / n.width, el.clientHeight / n.height)));
        live.current.touched = true;
        centre();
    }

    function zoom(step: number): void {
        const el = viewport.current;
        if (!el) return;
        const before = live.current.scale;
        const next = Math.round(Math.min(1.6, Math.max(0.4, before + step)) * 10) / 10;
        const cx = el.clientWidth / 2;
        const cy = el.clientHeight / 2;
        const o = live.current.offset;
        setOffset({
            x: cx - ((cx - o.x) / before) * next,
            y: cy - ((cy - o.y) / before) * next,
        });
        setScale(next);
        live.current.touched = true;
    }

    useImperativeHandle(ref, () => ({ fit }));

    const drag = useRef<{ x: number; y: number; ox: number; oy: number; id: number } | null>(null);

    function startPan(event: ReactPointerEvent<HTMLDivElement>): void {
        if (event.button !== 0) return;
        if ((event.target as HTMLElement).closest('[data-map-item]')) return;
        drag.current = {
            x: event.clientX,
            y: event.clientY,
            ox: live.current.offset.x,
            oy: live.current.offset.y,
            id: event.pointerId,
        };
        viewport.current?.setPointerCapture(event.pointerId);
    }

    function pan(event: ReactPointerEvent<HTMLDivElement>): void {
        const d = drag.current;
        if (!d || d.id !== event.pointerId) return;
        setOffset({
            x: d.ox + event.clientX - d.x,
            y: d.oy + event.clientY - d.y,
        });
        live.current.touched = true;
    }

    function endPan(event: ReactPointerEvent<HTMLDivElement>): void {
        const d = drag.current;
        if (!d || d.id !== event.pointerId) return;
        viewport.current?.releasePointerCapture(event.pointerId);
        drag.current = null;
    }

    // Kept in a ref so the observer and the frame below call the latest one.
    const relayoutRef = useRef<() => void>(() => {});
    useEffect(() => {
        relayoutRef.current = () => {
            measure();
            if (!live.current.touched && live.current.scale === 1) setOffset({ x: 0, y: 0 });
        };
    });

    const shape = JSON.stringify([groups, links]);
    const hasNodes = nodes.length > 0;
    useEffect(() => {
        const frame = requestAnimationFrame(() => relayoutRef.current());
        return () => cancelAnimationFrame(frame);
    }, [shape]);

    useEffect(() => {
        if (!hasNodes) return;
        let frame = 0;
        const observer = new ResizeObserver(() => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => relayoutRef.current());
        });
        if (viewport.current) observer.observe(viewport.current);
        if (content.current) observer.observe(content.current);
        frame = requestAnimationFrame(() => relayoutRef.current());
        return () => {
            cancelAnimationFrame(frame);
            observer.disconnect();
        };
    }, [hasNodes]);

    const dotStyle = (state: ProjectNode['state']): CSSProperties => ({
        background: statusColours[state],
        boxShadow: `0 0 4px color-mix(in srgb, ${statusColours[state]} 50%, transparent)`,
    });

    const cardBody = (node: ProjectNode) => (
        <>
            <span className="flex size-8 shrink-0 items-center justify-center rounded-[8px] border-[0.5px] border-[#e0e0e0] bg-[#f4f4f4] dark:border-[#383838] dark:bg-[#262626]">
                <BrandLogo name={nodeLogo(node)} src={node.icon} size={18} />
            </span>
            <span className="flex min-w-0 grow flex-col">
                <span className="truncate text-[13px]/[18px] font-medium tracking-[-0.01em] text-fg-primary">{node.name}</span>
                <span className="truncate text-[12px]/4 tracking-[-0.005em] text-fg-tertiary">{sub(node)}</span>
            </span>
        </>
    );

    return (
        <section className={cn('flex min-w-0 flex-col overflow-hidden rounded-[10px] border-[0.5px] border-edge-card bg-[#fafafa] shadow-card dark:bg-[#151515]', className)} aria-label={trans('Map')}>
            <header className="flex h-10 shrink-0 items-center gap-2 border-b-[0.5px] border-edge-cell pr-2.5 pl-3.5">
                <h2 className="text-[13px]/5 font-medium tracking-[-0.01em] text-fg-primary">{trans('Map')}</h2>
                {nodes.length ? <p className="truncate text-[13px]/5 tracking-[-0.005em] text-fg-tertiary">{summary}</p> : null}
                <span className="grow" />
                <button type="button" className={control} disabled={!nodes.length} aria-label={trans('Zoom out')} onClick={() => zoom(-0.1)}>
                    −
                </button>
                <button type="button" className={control} disabled={!nodes.length} aria-label={trans('Zoom in')} onClick={() => zoom(0.1)}>
                    +
                </button>
                <button type="button" className={control} disabled={!nodes.length} onClick={fit}>
                    {trans('Fit')}
                </button>
            </header>

            {!nodes.length ? (
                <div className="flex min-h-[279px] flex-col items-center justify-center bg-[radial-gradient(circle,var(--map-dot)_0.75px,transparent_0.9px)] [background-size:20px_20px] px-6 py-10 text-center [--map-dot:rgb(0_0_0/0.1)] dark:[--map-dot:rgb(255_255_255/0.09)]">
                    <p className="text-[13px]/5 font-medium text-fg-primary">{emptyTitle}</p>
                    <p className="mt-1 max-w-sm text-[13px]/5 text-pretty text-fg-tertiary">{trans('Start with an app you’ve deployed, then add a database, a cache or storage.')}</p>
                    {canManage ? <DashButton className="mt-4" icon={Plus} label={trans('Add an app')} onClick={() => onAddApp?.()} /> : null}
                </div>
            ) : (
                <div
                    ref={viewport}
                    className="relative cursor-grab touch-none overflow-hidden select-none [--map-dot:rgb(0_0_0/0.1)] active:cursor-grabbing dark:[--map-dot:rgb(255_255_255/0.09)]"
                    style={{
                        height: `${viewportHeight}px`,
                        backgroundImage: 'radial-gradient(circle, var(--map-dot) 0.75px, transparent 0.9px)',
                        backgroundSize: `${20 * scale}px ${20 * scale}px`,
                        backgroundPosition: `${offset.x}px ${offset.y}px`,
                    }}
                    onPointerDown={startPan}
                    onPointerMove={pan}
                    onPointerUp={endPan}
                    onPointerCancel={endPan}
                >
                    <div
                        ref={content}
                        className="absolute top-0 left-0 flex w-max origin-top-left items-stretch gap-[177px] px-6 pt-[18px] pb-[17px]"
                        style={{
                            transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
                        }}
                    >
                        <svg className="pointer-events-none absolute top-0 left-0 overflow-visible" width={natural.width} height={natural.height} aria-hidden="true">
                            {wires.map((wire) => (
                                <g key={wire.id}>
                                    <path
                                        d={wire.d}
                                        fill="none"
                                        strokeWidth="1.2"
                                        strokeDasharray={wire.state === 'pending' ? '3 4' : undefined}
                                        className={
                                            wire.state === 'failed'
                                                ? 'stroke-status-down'
                                                : wire.state === 'pending'
                                                  ? 'animate-[dash-flow_1.4s_linear_infinite] stroke-status-deploying motion-reduce:animate-none'
                                                  : 'stroke-[#c4c4c4] dark:stroke-[#4a4a4a]'
                                        }
                                    />
                                    {[wire.from, wire.to].map((p, i) => (
                                        <circle key={i} cx={p.x} cy={p.y} r="2.5" className="fill-[#b0b0b0] dark:fill-[#6a6a6a]" />
                                    ))}
                                </g>
                            ))}
                        </svg>

                        {[left, right].map((column, c) => (
                            <div key={c} className="flex w-[270px] flex-col gap-5">
                                {column.map((group) => (
                                    <div
                                        key={group.id}
                                        className="relative flex grow flex-col justify-center rounded-[12px] border border-dashed border-[#d4d4d4] bg-black/[0.01] px-[20.5px] pt-[35px] pb-[15px] dark:border-[#343434] dark:bg-white/[0.01]"
                                    >
                                        <p className="absolute top-2 left-[11px] flex items-center gap-1.5" title={memberTitle(group)}>
                                            <BrandLogo name={group.provider} size={12} fallback={false} />
                                            <span className="text-[12px]/4 font-medium tracking-[-0.005em] text-fg-secondary">{group.name}</span>
                                            {group.member ? <span className="font-ui-mono text-[11px]/4 text-fg-tertiary">{group.member.address}</span> : null}
                                            {group.member && group.member.state !== 'up' ? <span className={cn('size-1.5 rounded-full', memberDot[group.member.state])} /> : null}
                                        </p>

                                        {group.nodes.map((node, i) => (
                                            <div key={node.id} ref={cardRef(node.id)} data-map-item className="w-[228px]" style={{ marginTop: gapBefore(group, i) }}>
                                                {canManage ? (
                                                    <DropdownMenu>
                                                        <DropdownMenuTrigger asChild>
                                                            <button
                                                                type="button"
                                                                className={cn(
                                                                    card,
                                                                    'cursor-pointer hover:border-edge-tile focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--ds-ring) data-[state=open]:border-edge-tile',
                                                                )}
                                                                aria-label={trans('Options for :name', {
                                                                    name: node.name,
                                                                })}
                                                            >
                                                                {cardBody(node)}
                                                                {node.data ? (
                                                                    <DatabaseBackup
                                                                        className={cn('size-3 shrink-0', node.data.state === 'failed' ? 'text-status-down' : 'text-fg-faint')}
                                                                        strokeWidth={1.75}
                                                                        aria-label={dataLabel(node)}
                                                                    />
                                                                ) : null}
                                                                <span className={cn('size-[7px] shrink-0 rounded-full', node.state === 'deploying' && 'animate-pulse')} style={dotStyle(node.state)} title={stateLabel(node)} />
                                                            </button>
                                                        </DropdownMenuTrigger>
                                                        <DropdownMenuContent className="ds-modal min-w-52 font-ui" align="start">
                                                            <NodeMenuItems
                                                                node={node}
                                                                unlinked={unlinked(node)}
                                                                links={linksOf(node)}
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
                                                ) : node.href ? (
                                                    <Link href={node.href} className={card}>
                                                        {cardBody(node)}
                                                        <span className="size-[7px] shrink-0 rounded-full" style={dotStyle(node.state)} title={stateLabel(node)} />
                                                    </Link>
                                                ) : (
                                                    <div className={card}>
                                                        {cardBody(node)}
                                                        <span className="size-[7px] shrink-0 rounded-full" style={dotStyle(node.state)} title={stateLabel(node)} />
                                                    </div>
                                                )}
                                            </div>
                                        ))}
                                    </div>
                                ))}

                                {canManage && !column.length && (c === 0 || !resources.length) ? (
                                    c === 0 ? (
                                        <button type="button" data-map-item className={cn(ghost, 'mx-[21px]')} onClick={() => onAddApp?.()}>
                                            <Plus className="size-3.5" strokeWidth={1.75} />
                                            {trans('Add an app')}
                                        </button>
                                    ) : (
                                        <DropdownMenu>
                                            <DropdownMenuTrigger asChild>
                                                <button type="button" data-map-item className={cn(ghost, 'mx-[21px]')} disabled={busy || !canDeploy}>
                                                    <Plus className="size-3.5" strokeWidth={1.75} />
                                                    {trans('Add a database, cache or storage')}
                                                </button>
                                            </DropdownMenuTrigger>
                                            <DropdownMenuContent className="ds-modal min-w-56 font-ui" align="start">
                                                {resourceKinds.map((option) => (
                                                    <DropdownMenuItem key={option.kind} onSelect={() => onAddResource?.(option.kind)}>
                                                        <BrandLogo name={option.template} />
                                                        {trans(kindLabels[option.kind])}
                                                        <span className="ml-auto text-xs text-fg-muted">{softwareName(null, option.template)}</span>
                                                    </DropdownMenuItem>
                                                ))}
                                                <DropdownMenuSeparator />
                                                <DropdownMenuItem onSelect={() => onAddExisting?.()}>
                                                    <Plus className="size-4" strokeWidth={1.75} />
                                                    {trans('A service you’ve deployed')}
                                                </DropdownMenuItem>
                                            </DropdownMenuContent>
                                        </DropdownMenu>
                                    )
                                ) : null}
                            </div>
                        ))}

                        {wires
                            .filter((w) => w.label)
                            .map((wire) => (
                                <span
                                    key={`label-${wire.id}`}
                                    className={cn(
                                        'pointer-events-none absolute -translate-y-1/2 rounded-[5px] border-[0.5px] border-edge-strong bg-white px-1.5 py-0.5 font-ui-mono text-[10.5px]/[14px] whitespace-nowrap dark:bg-[#191919]',
                                        wire.state === 'failed' ? 'text-status-down' : 'text-fg-tertiary',
                                        !wire.start && '-translate-x-1/2',
                                    )}
                                    style={{
                                        left: `${wire.labelAt.x}px`,
                                        top: `${wire.labelAt.y}px`,
                                    }}
                                    title={wire.error ?? undefined}
                                >
                                    {wire.label}
                                </span>
                            ))}
                    </div>
                </div>
            )}
        </section>
    );
}
