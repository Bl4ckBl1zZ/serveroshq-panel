/** resources/js/components/workflows/WorkflowEdges.vue */
import { Fragment } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';
import { inAnchor, nodeHeight, openPorts, outAnchor, portPoint, wire } from './geometry';
import type { Point } from './geometry';
import { PORT_LABELS } from './kinds';
import type { PortId, Run, WorkflowEdge, WorkflowNode } from './kinds';
import type { Selection } from './useWorkflowEditor';

export type EdgePreview = { from: Point; to: Point };

function at(point: Point) {
    return { left: `${point.x}px`, top: `${point.y}px` };
}

export default function WorkflowEdges({
    nodes,
    edges,
    sizes,
    selection,
    snapKey,
    targetKey,
    preview,
    run,
    readOnly,
    onEdgePointerdown,
    onEndpointPointerdown,
    onDeleteEdge,
}: {
    nodes: WorkflowNode[];
    edges: WorkflowEdge[];
    sizes: Record<string, number>;
    selection: Selection;
    snapKey: string | null;
    targetKey: string | null;
    preview: EdgePreview | null;
    run: Run | null;
    readOnly: boolean;
    onEdgePointerdown: (id: string, event: ReactPointerEvent) => void;
    onEndpointPointerdown: (source: string, port: PortId, event: ReactPointerEvent) => void;
    onDeleteEdge: () => void;
}) {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const traversed = new Set(Object.values(run?.steps ?? {}).flatMap((s) => s.edges ?? []));

    function sourceRan(id: string): boolean {
        const state = run?.steps[id]?.state;

        return state === 'succeeded' || state === 'failed';
    }

    function label(edge: WorkflowEdge, ran: boolean): string | null {
        if (PORT_LABELS[edge.port]) return PORT_LABELS[edge.port] ?? null;
        if (!ran) return null;
        const message = run?.steps[edge.source]?.message?.trim();

        return message && message.length <= 24 ? message : null;
    }

    const wires = edges.flatMap((edge) => {
        const source = byId.get(edge.source);
        const target = byId.get(edge.target);
        if (!source || !target) return [];
        const from = outAnchor(source, nodeHeight(source, sizes), edge.port, target);
        const to = inAnchor(target, nodeHeight(target, sizes), source, edge.port);
        const ran = traversed.has(edge.id);
        const state: 'ran' | 'skipped' | 'idle' = ran ? 'ran' : run && edge.port !== 'out' && sourceRan(edge.source) ? 'skipped' : 'idle';

        return [{ edge, from, to, state, label: label(edge, ran), ...wire(from, to) }];
    });

    const open = openPorts(nodes, edges, sizes).filter((port) => port.port !== 'failed' || (selection?.type === 'node' && selection.id === port.source.id));

    const target = readOnly || !targetKey ? null : (open.find((p) => `${p.source.id}:${p.port}` === targetKey) ?? null);

    const selectedWire = selection?.type === 'edge' ? wires.find((w) => w.edge.id === selection.id) : undefined;

    const ports: { key: string; point: Point; ran: boolean }[] = [];
    for (const w of wires) {
        const ran = w.state === 'ran';
        ports.push({ key: `${w.edge.id}-from`, point: w.from.point, ran }, { key: `${w.edge.id}-to`, point: w.to.point, ran });
    }

    function openPortPoint(source: WorkflowNode, port: PortId): Point {
        return portPoint(source, nodeHeight(source, sizes), port);
    }

    const targetPoint = target ? openPortPoint(target.source, target.port) : null;

    return (
        <>
            <svg aria-hidden="true" width="1" height="1" className="pointer-events-none absolute top-0 left-0 overflow-visible">
                <defs>
                    <filter id="wf-glow" x="-50%" y="-50%" width="200%" height="200%" filterUnits="objectBoundingBox">
                        <feGaussianBlur stdDeviation="3" />
                    </filter>
                </defs>
                {wires.map((w) => {
                    const chosen = selection?.type === 'edge' && selection.id === w.edge.id;

                    return (
                        <g key={w.edge.id}>
                            {w.state === 'ran' ? <path d={w.path} fill="none" stroke="#3EC46D" strokeWidth="5" strokeLinecap="round" opacity="0.35" filter="url(#wf-glow)" /> : null}
                            <path
                                d={w.path}
                                fill="none"
                                strokeLinecap="round"
                                className="transition-[stroke] duration-150"
                                stroke={chosen ? 'var(--dash-blue)' : w.state === 'ran' ? '#4FD47F' : 'var(--wf-wire)'}
                                strokeWidth={chosen ? 1.8 : 1.4}
                                strokeDasharray={w.state === 'skipped' ? '2 4' : undefined}
                            />
                            {run?.state === 'running' && w.state === 'ran' ? (
                                <path d={w.path} fill="none" stroke="#ffffff" strokeOpacity="0.6" strokeWidth="1.4" strokeLinecap="round" strokeDasharray="4 8" className="wf-dash motion-reduce:hidden" />
                            ) : null}
                            <path d={w.path} fill="none" stroke="transparent" strokeWidth="14" className="[pointer-events:stroke] cursor-pointer" onPointerDown={(e) => onEdgePointerdown(w.edge.id, e)} />
                        </g>
                    );
                })}
                {targetPoint ? <path d={`M${targetPoint.x} ${targetPoint.y + 4}v30`} stroke="var(--wf-wire)" strokeWidth="1.2" strokeDasharray="3 3" /> : null}
                {preview ? (
                    <path d={wire({ point: preview.from, side: 'bottom' }, { point: preview.to, side: 'top' }).path} fill="none" stroke="var(--wf-wire-hover)" strokeWidth="1.4" strokeDasharray="4 4" />
                ) : null}
            </svg>

            {ports.map((port) => (
                <span
                    key={port.key}
                    aria-hidden="true"
                    className={cn(
                        'pointer-events-none absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-(--wf-port-ring)',
                        port.ran ? 'bg-[#5FE08F] shadow-[0_0_8px_rgb(62_196_109/0.9)]' : 'bg-(--wf-port)',
                    )}
                    style={at(port.point)}
                />
            ))}

            {open.map((port) => {
                const key = `${port.source.id}:${port.port}`;

                return (
                    <Fragment key={key}>
                        <span
                            role="button"
                            aria-label={trans('Add a step after :title', { title: port.source.title })}
                            title={trans('Click to add a step here, or drag to connect')}
                            className={cn(
                                'absolute size-3 -translate-x-1/2 -translate-y-1/2 cursor-crosshair rounded-full border-2 border-(--wf-port-ring) bg-(--wf-port) transition-transform before:absolute before:-inset-2 before:rounded-full hover:scale-125',
                                snapKey === key && 'scale-125 bg-dash-blue!',
                                readOnly && 'pointer-events-none',
                            )}
                            style={at(port.point)}
                            onPointerDown={(e) => onEndpointPointerdown(port.source.id, port.port, e)}
                        />
                        {PORT_LABELS[port.port] ? (
                            <span
                                className="pointer-events-none absolute -translate-x-1/2 translate-y-3 rounded-full border-[0.5px] border-edge-row bg-surface-card-footer px-2 py-0.5 text-[11.5px]/4 tracking-[-0.005em] whitespace-nowrap text-fg-secondary"
                                style={at(port.point)}
                            >
                                {PORT_LABELS[port.port]}
                            </span>
                        ) : null}
                    </Fragment>
                );
            })}

            {wires
                .filter((w) => w.label)
                .map((w) => (
                    <span
                        key={`label-${w.edge.id}`}
                        className={cn(
                            'absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-[0.5px] bg-surface-card-footer px-2 py-0.5 text-[11.5px]/4 tracking-[-0.005em] whitespace-nowrap text-fg-secondary',
                            w.state === 'ran' ? 'border-[#c6e8d1] dark:border-[#2c3a30]' : 'border-edge-row',
                        )}
                        style={at(w.mid)}
                        onPointerDown={(e) => onEdgePointerdown(w.edge.id, e)}
                    >
                        {w.label}
                    </span>
                ))}

            {target && targetPoint ? (
                <button
                    type="button"
                    className="absolute flex size-[22px] -translate-x-1/2 cursor-pointer items-center justify-center rounded-full border border-[#5fe08f] bg-(--wf-handle) text-fg-primary shadow-[0_0_8px_rgb(62_196_109/0.45)] hover:scale-110"
                    style={{ left: `${targetPoint.x}px`, top: `${targetPoint.y + 34}px` }}
                    aria-label={trans('Add a step after :title', { title: target.source.title })}
                    onPointerDown={(e) => {
                        e.stopPropagation();
                        onEndpointPointerdown(target.source.id, target.port, e);
                    }}
                >
                    <FilledIcon name="plus-fill" size={12} />
                </button>
            ) : null}

            {selectedWire && !readOnly ? (
                <div className="absolute -translate-x-1/2 -translate-y-[calc(100%+14px)]" style={at(selectedWire.mid)} onPointerDown={(e) => e.stopPropagation()}>
                    <button type="button" className="dash-button dash-button--secondary dash-button--sm" onClick={onDeleteEdge}>
                        {trans('Delete')}
                    </button>
                </div>
            ) : null}
        </>
    );
}
