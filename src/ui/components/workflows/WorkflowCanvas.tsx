/**
 * resources/js/components/workflows/WorkflowCanvas.vue
 *
 * The editor's state lives in the store (useWorkflowEditor). Pointer handlers
 * run on window listeners after the render that set them up, so they read the
 * store with `editor.getState()` rather than the values this render saw.
 */
import { useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode, Ref } from 'react';
import BrandLogo from '@/ui/components/dash/BrandLogo';
import FilledIcon from '@/ui/components/icons/FilledIcon';
import { useWatch } from '@/ui/lib/hooks';
import { trans } from '@/ui/lib/i18n';
import { cn } from '@/ui/lib/utils';
import {
    GRID_SIZE,
    MAX_ZOOM,
    MIN_ZOOM,
    NODE_HEIGHT,
    NODE_WIDTH,
    clampZoom,
    freePlacement,
    hasInput,
    inAnchor,
    nodeHeight,
    openPorts,
    outAnchor,
    placementFor,
    portFromPointer,
    snapToNodes,
    tidy,
    toWorld,
    zoomAround,
} from './geometry';
import type { OpenPort, Point, View } from './geometry';
import { EVENTS, FROM_TRIGGER, STEPS } from './kinds';
import type { Options, PortId, StepKind, WorkflowEdge, WorkflowNode } from './kinds';
import NodePanel from './NodePanel';
import StepPicker from './StepPicker';
import { useEditorState, useWorkflowEditor } from './useWorkflowEditor';
import type { Selection } from './useWorkflowEditor';
import { nodeSubtitle, nodeVisual } from './visual';
import WorkflowEdges from './WorkflowEdges';
import type { EdgePreview } from './WorkflowEdges';
import WorkflowNodeCard from './WorkflowNode';

export type WorkflowCanvasHandle = { fitView: (options?: { animate?: boolean }) => void };

const SNAP_RADIUS = 48;
const DRAG_THRESHOLD = 4;
const ZOOM_STEP = 1.25;
const PICKER_INSET = 320;
const INSPECTOR_INSET = 480;
const SNAP_TOLERANCE = 10;
const MARGIN = 60;

type PaletteDrag = {
    kind: StepKind;
    clientX: number;
    clientY: number;
    snap: OpenPort | null;
    placement: Point | null;
};

type LinkDrag = {
    source: string;
    port: PortId | null;
    pointer: Point;
    target: string | null;
};

const PORT_ORDER: Record<PortId, number> = {
    true: 0,
    out: 1,
    false: 2,
    failed: 3,
};

/** The open port a new step goes after: the one picked, the selected step's, else the end of the chain. */
function targetPort(nodes: WorkflowNode[], edges: WorkflowEdge[], sizes: Record<string, number>, pending: { source: string; port: PortId } | null, selection: Selection): OpenPort | null {
    const ports = openPorts(nodes, edges, sizes);
    if (pending) {
        const port = ports.find((p) => p.source.id === pending.source && p.port === pending.port);
        if (port) return port;
    }
    if (selection?.type === 'node') {
        const id = selection.id;
        const port = ports.find((p) => p.source.id === id && p.port !== 'failed');
        if (port) return port;
    }
    const root = nodes.find((n) => n.kind === 'trigger');
    const order: string[] = [];
    if (root) {
        const queue = [root.id];
        const seen = new Set(queue);
        while (queue.length) {
            const id = queue.shift()!;
            order.push(id);
            for (const edge of edges.filter((e) => e.source === id).sort((a, b) => PORT_ORDER[a.port] - PORT_ORDER[b.port])) {
                if (seen.has(edge.target)) continue;
                seen.add(edge.target);
                queue.push(edge.target);
            }
        }
    }
    const rank = (id: string) => {
        const i = order.indexOf(id);

        return i === -1 ? Infinity : i;
    };
    const candidates = ports.filter((p) => p.port !== 'failed').sort((a, b) => rank(a.source.id) - rank(b.source.id) || PORT_ORDER[a.port] - PORT_ORDER[b.port]);
    const leaf = candidates.find((p) => !edges.some((e) => e.source === p.source.id));

    return leaf ?? candidates[0] ?? null;
}

const dockButton =
    'flex h-8 shrink-0 cursor-pointer items-center justify-center rounded-[8px] px-3 text-[13px]/5 font-medium tracking-[-0.01em] text-fg-secondary transition-colors hover:bg-black/[0.05] hover:text-fg-primary focus-visible:outline-2 focus-visible:outline-(--ds-ring) disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent dark:hover:bg-[#242424]';

export default function WorkflowCanvas({
    options,
    webhookUrl,
    twoFactor,
    problems,
    insetLeft,
    onRotateWebhook,
    dock,
    children,
    ref,
}: {
    options: Options;
    webhookUrl: string | null;
    twoFactor: boolean;
    problems: Record<string, string>;
    insetLeft?: number;
    onRotateWebhook?: () => void;
    /** Vue's #dock slot: buttons at the start of the bottom toolbar. */
    dock?: ReactNode;
    children?: ReactNode;
    ref?: Ref<WorkflowCanvasHandle>;
}) {
    const editor = useWorkflowEditor();
    const nodes = useEditorState((s) => s.nodes);
    const edges = useEditorState((s) => s.edges);
    const sizes = useEditorState((s) => s.sizes);
    const view = useEditorState((s) => s.view);
    const selection = useEditorState((s) => s.selection);
    const readOnly = useEditorState((s) => s.readOnly);
    const inspector = useEditorState((s) => s.inspector);
    const run = useEditorState((s) => s.run);
    const pendingPort = useEditorState((s) => s.pendingPort);

    const container = useRef<HTMLDivElement>(null);
    const pickerEl = useRef<HTMLElement>(null);

    const [palette, setPalette] = useState<PaletteDrag | null>(null);
    const [link, setLink] = useState<LinkDrag | null>(null);
    const [draggingNode, setDraggingNode] = useState<string | null>(null);
    const [panning, setPanning] = useState(false);

    const stopTracking = useRef<(() => void) | null>(null);
    const animation = useRef(0);

    const state = () => editor.getState();
    const setView = (next: View) => editor.setView(next);

    function bounds(): DOMRect {
        return container.current!.getBoundingClientRect();
    }

    function track(onMove: (event: PointerEvent) => void, onEnd: (event: PointerEvent, cancelled: boolean) => void): void {
        stopTracking.current?.();
        const up = (event: PointerEvent) => {
            stop();
            onEnd(event, false);
        };
        const cancel = (event: PointerEvent) => {
            stop();
            onEnd(event, true);
        };
        function stop() {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', cancel);
            stopTracking.current = null;
        }
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', cancel);
        stopTracking.current = () => cancel(new PointerEvent('pointercancel'));
    }

    function animateView(update: (current: View) => View): void {
        cancelAnimationFrame(animation.current);
        const from = { ...state().view };
        const to = update(from);
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            setView(to);

            return;
        }
        const start = performance.now();
        const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
        const frame = (now: number) => {
            const t = Math.min(1, (now - start) / 250);
            const p = ease(t);
            setView({
                x: from.x + (to.x - from.x) * p,
                y: from.y + (to.y - from.y) * p,
                zoom: from.zoom + (to.zoom - from.zoom) * p,
            });
            if (t < 1) animation.current = requestAnimationFrame(frame);
        };
        animation.current = requestAnimationFrame(frame);
    }

    function rightInset(width: number): number {
        const s = state();
        if (s.inspector && width >= 1100) return INSPECTOR_INSET;

        return !s.readOnly && width >= 900 ? PICKER_INSET : 0;
    }

    function findSnap(world: Point, zoom: number) {
        const s = state();
        let best: { port: OpenPort; placement: Point } | null = null;
        let bestDistance = Infinity;
        for (const port of openPorts(s.nodes, s.edges, s.sizes)) {
            const placement = placementFor(port.source, port.port, s.sizes);
            const distance = Math.hypot(world.x - port.point.x, world.y - port.point.y) * zoom;
            const inside = world.x >= placement.x && world.x <= placement.x + NODE_WIDTH && world.y >= placement.y && world.y <= placement.y + NODE_HEIGHT;
            if ((distance <= SNAP_RADIUS || inside) && distance < bestDistance) {
                best = { port, placement: freePlacement(placement, s.nodes, s.sizes) };
                bestDistance = distance;
            }
        }

        return best;
    }

    function nodeAt(world: Point, exclude: string): string | null {
        const s = state();
        for (let i = s.nodes.length - 1; i >= 0; i--) {
            const node = s.nodes[i];
            if (node.id === exclude || !hasInput(node)) continue;
            const height = nodeHeight(node, s.sizes);
            if (world.x >= node.x - 8 && world.x <= node.x + NODE_WIDTH + 8 && world.y >= node.y - 16 && world.y <= node.y + height) return node.id;
        }

        return null;
    }

    function reveal(node: WorkflowNode): void {
        if (!container.current) return;
        const rect = bounds();
        const current = state().view;
        const right = rightInset(rect.width) || 16;
        const left = rect.width / 2 + current.x + node.x * current.zoom;
        const top = current.y + node.y * current.zoom;
        const visible = left >= 16 && left + NODE_WIDTH * current.zoom <= rect.width - right && top >= 16 && top + (NODE_HEIGHT + 60) * current.zoom <= rect.height - 80;
        if (visible) return;
        const centerX = (rect.width - right) / 2;
        animateView((value) => ({
            ...value,
            x: centerX - rect.width / 2 - (node.x + NODE_WIDTH / 2) * value.zoom,
            y: rect.height / 2 - (node.y + NODE_HEIGHT / 2) * value.zoom,
        }));
    }

    function create(kind: StepKind, position: Point, source: { source: string; port: PortId } | null): WorkflowNode {
        const node = editor.createNode(kind, position.x, position.y);
        const event = EVENTS.find((e) => e.id === state().nodes.find((n) => n.kind === 'trigger')?.rules.event);
        if (event?.machine && ['restart', 'start', 'stop', 'backup', 'command', 'redeploy'].includes(kind)) {
            node.rules.machine_id = FROM_TRIGGER;
            if (event.service === (kind === 'redeploy' ? 'deploy' : 'key') && kind !== 'backup') node.rules.service = FROM_TRIGGER;
        }
        editor.addNode(node, source);

        return node;
    }

    const target = targetPort(nodes, edges, sizes, pendingPort, selection);
    const targetKey = target ? `${target.source.id}:${target.port}` : null;
    const targetLabel = (() => {
        if (!target) return null;
        const title = target.source.title || STEPS[target.source.kind].title;

        return target.port === 'true' || target.port === 'false' ? `${title} (${target.port === 'true' ? 'yes' : 'no'})` : title;
    })();

    function addToNextSlot(kind: StepKind): void {
        const s = state();
        if (s.readOnly) return;
        const port = targetPort(s.nodes, s.edges, s.sizes, s.pendingPort, s.selection);
        if (port) {
            const node = create(kind, freePlacement(placementFor(port.source, port.port, s.sizes), s.nodes, s.sizes), { source: port.source.id, port: port.port });
            editor.openInspector(node.id, 'build');
            requestAnimationFrame(() => reveal(node));

            return;
        }
        const rect = bounds();
        const middle = toWorld(rect.left + (rect.width - rightInset(rect.width)) / 2, rect.top + rect.height / 3, rect, s.view);
        const node = create(kind, freePlacement({ x: middle.x - NODE_WIDTH / 2, y: middle.y }, s.nodes, s.sizes), null);
        editor.openInspector(node.id, 'build');
        requestAnimationFrame(() => reveal(node));
    }

    function resolvePalette(kind: StepKind, clientX: number, clientY: number): PaletteDrag {
        const base: PaletteDrag = { kind, clientX, clientY, snap: null, placement: null };
        const rect = bounds();
        const panel = pickerEl.current?.getBoundingClientRect();
        const overPanel = panel && clientX >= panel.left && clientX <= panel.right && clientY >= panel.top && clientY <= panel.bottom;
        const inside = clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom;
        if (overPanel || !inside) return base;
        const current = state().view;
        const world = toWorld(clientX, clientY, rect, current);
        const snap = findSnap(world, current.zoom);
        if (snap) return { ...base, snap: snap.port, placement: snap.placement };

        return { ...base, placement: { x: world.x - NODE_WIDTH / 2, y: world.y - NODE_HEIGHT / 2 } };
    }

    function onItemPointerdown(kind: StepKind, event: ReactPointerEvent): void {
        if (event.button !== 0 || state().readOnly) return;
        const startX = event.clientX;
        const startY = event.clientY;
        let active = false;
        track(
            (move) => {
                if (!active && Math.hypot(move.clientX - startX, move.clientY - startY) < DRAG_THRESHOLD) return;
                active = true;
                setPalette(resolvePalette(kind, move.clientX, move.clientY));
            },
            (end, cancelled) => {
                setPalette(null);
                if (cancelled) return;
                if (!active) {
                    addToNextSlot(kind);

                    return;
                }
                const drop = resolvePalette(kind, end.clientX, end.clientY);
                if (!drop.placement) return;
                const node = create(kind, drop.placement, drop.snap ? { source: drop.snap.source.id, port: drop.snap.port } : null);
                editor.openInspector(node.id, 'build');
            },
        );
    }

    function onNodePointerdown(id: string, event: ReactPointerEvent): void {
        if (event.button !== 0) return;
        event.stopPropagation();
        editor.set({ selection: { type: 'node', id }, pendingPort: null });
        if (state().readOnly) {
            editor.openInspector(id);

            return;
        }
        const node = state().nodes.find((n) => n.id === id);
        if (!node) return;
        const zoom = state().view.zoom;
        const startX = event.clientX;
        const startY = event.clientY;
        const origin = { x: node.x, y: node.y };
        let active = false;
        track(
            (move) => {
                const dx = move.clientX - startX;
                const dy = move.clientY - startY;
                if (!active) {
                    if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
                    active = true;
                    editor.checkpoint();
                    setDraggingNode(id);
                }
                const s = state();
                const moving = { x: origin.x + dx / zoom, y: origin.y + dy / zoom, width: NODE_WIDTH, height: nodeHeight(node, s.sizes) };
                const others = s.nodes.filter((n) => n.id !== id).map((n) => ({ x: n.x, y: n.y, width: NODE_WIDTH, height: nodeHeight(n, s.sizes) }));
                const snapped = snapToNodes(moving, others, SNAP_TOLERANCE / zoom);
                editor.moveNode(id, Math.round(snapped.x), Math.round(snapped.y));
            },
            () => setDraggingNode(null),
        );
    }

    function startLink(source: string, port: PortId | null, event: ReactPointerEvent): void {
        if (event.button !== 0 || state().readOnly) return;
        event.stopPropagation();
        const startX = event.clientX;
        const startY = event.clientY;
        let moved = false;
        const measure = (clientX: number, clientY: number): LinkDrag => {
            const pointer = toWorld(clientX, clientY, bounds(), state().view);

            return { source, port, pointer, target: nodeAt(pointer, source) };
        };
        track(
            (move) => {
                if (!moved && Math.hypot(move.clientX - startX, move.clientY - startY) < DRAG_THRESHOLD) return;
                moved = true;
                setLink(measure(move.clientX, move.clientY));
            },
            (end, cancelled) => {
                setLink(null);
                if (cancelled) return;
                if (!moved) {
                    if (port) editor.set({ pendingPort: { source, port }, inspector: null });

                    return;
                }
                const result = measure(end.clientX, end.clientY);
                if (!result.target) return;
                const sourceNode = state().nodes.find((n) => n.id === source);
                if (!sourceNode) return;
                editor.connect(source, port ?? portFromPointer(sourceNode, result.pointer.x), result.target);
            },
        );
    }

    function onEdgePointerdown(id: string, event: ReactPointerEvent): void {
        if (event.button !== 0 || state().readOnly) return;
        event.stopPropagation();
        editor.set({ selection: { type: 'edge', id } });
    }

    function onCanvasPointerdown(event: ReactPointerEvent): void {
        if (event.button !== 0 && event.button !== 1) return;
        cancelAnimationFrame(animation.current);
        const start = { ...state().view };
        const startX = event.clientX;
        const startY = event.clientY;
        let active = false;
        track(
            (move) => {
                const dx = move.clientX - startX;
                const dy = move.clientY - startY;
                if (!active) {
                    if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
                    active = true;
                    setPanning(true);
                }
                setView({ ...start, x: start.x + dx, y: start.y + dy });
            },
            () => {
                setPanning(false);
                if (!active) editor.set({ selection: null, pendingPort: null });
            },
        );
    }

    function onWheel(event: WheelEvent): void {
        if (event.target instanceof Element && event.target.closest('[data-canvas-overlay]')) return;
        event.preventDefault();
        cancelAnimationFrame(animation.current);
        const scale = event.deltaMode === 1 ? 16 : 1;
        const rect = bounds();
        const current = state().view;
        if (event.ctrlKey || event.metaKey) {
            const factor = Math.exp(-event.deltaY * scale * 0.01);
            setView(zoomAround(current, current.zoom * factor, event.clientX - rect.left, event.clientY - rect.top, rect.width));

            return;
        }
        setView({ ...current, x: current.x - event.deltaX * scale, y: current.y - event.deltaY * scale });
    }

    function onKeydown(event: KeyboardEvent): void {
        const element = event.target;
        if (element instanceof Element && element.closest("input, textarea, select, [contenteditable='true']")) return;
        const s = state();
        const key = event.key.toLowerCase();
        if ((event.metaKey || event.ctrlKey) && (key === 'z' || key === 'y')) {
            event.preventDefault();
            if (key === 'y' || event.shiftKey) editor.redo();
            else editor.undo();

            return;
        }
        if ((key === 'delete' || key === 'backspace') && s.selection && !s.readOnly) {
            event.preventDefault();
            editor.removeSelection();

            return;
        }
        if (key === 'escape') {
            stopTracking.current?.();
            setPalette(null);
            setLink(null);
            if (s.inspector) editor.set({ pendingPort: null, inspector: null });
            else editor.set({ pendingPort: null, selection: null });
        }
    }

    function zoomBy(factor: number): void {
        const rect = bounds();
        animateView((current) => zoomAround(current, current.zoom * factor, rect.width / 2, rect.height / 2, rect.width));
    }

    function overlayRect(rect: DOMRect): { left: number; top: number; bottom: number } | null {
        const element = state().inspector ? container.current?.querySelector('.wf-inspector') : pickerEl.current;
        if (!element) return null;
        const box = element.getBoundingClientRect();

        return { left: box.left - rect.left - 16, top: box.top - rect.top - 16, bottom: box.bottom - rect.top + 16 };
    }

    function fitView(fit: { animate?: boolean } = {}): void {
        const all = state().nodes;
        const known = state().sizes;
        if (!all.length || !container.current) return;
        const rect = bounds();
        const minX = Math.min(...all.map((n) => n.x));
        const maxX = Math.max(...all.map((n) => n.x + NODE_WIDTH));
        const minY = Math.min(...all.map((n) => n.y));
        const maxY = Math.max(...all.map((n) => n.y + nodeHeight(n, known)));
        const inset = rightInset(rect.width);
        const left = rect.width >= 900 ? (insetLeft ?? 0) : 0;
        const panel = overlayRect(rect);
        const place = (room: number): View => {
            const zoom = clampZoom(Math.min(1, (room - MARGIN * 2) / (maxX - minX), (rect.height - 200) / (maxY - minY)));
            const width = (maxX - minX) * zoom;
            const height = (maxY - minY) * zoom;
            const middle = Math.max(left + (rect.width - left - inset) / 2, left + MARGIN + width / 2);
            const top = Math.max(40, (rect.height - height) / 2 - 8);

            return { zoom, x: middle - rect.width / 2 - ((minX + maxX) / 2) * zoom, y: top - minY * zoom };
        };
        const covered = (candidate: View): boolean =>
            panel !== null &&
            all.some((n) => {
                const x = rect.width / 2 + candidate.x + n.x * candidate.zoom;
                const y = candidate.y + n.y * candidate.zoom;

                return x + NODE_WIDTH * candidate.zoom > panel.left && y < panel.bottom && y + nodeHeight(n, known) * candidate.zoom > panel.top;
            });
        let next = place(rect.width - left);
        if (covered(next)) next = place(rect.width - left - inset);
        if (fit.animate === false) setView(next);
        else animateView(() => next);
    }

    function tidyUp(): void {
        const s = state();
        if (s.readOnly || !s.nodes.length) return;
        editor.checkpoint();
        const positions = tidy(s.nodes, s.edges);
        for (const [id, point] of Object.entries(positions)) {
            editor.moveNode(id, Math.round(point.x), Math.round(point.y));
        }
        requestAnimationFrame(() => fitView());
    }

    function focusNode(id: string): void {
        const node = state().nodes.find((n) => n.id === id);
        if (node) reveal(node);
    }

    function appendTo(sourceId: string, kind: StepKind): void {
        const s = state();
        const source = s.nodes.find((n) => n.id === sourceId);
        if (!source) return;
        const port = openPorts(s.nodes, s.edges, s.sizes).find((p) => p.source.id === sourceId && p.port !== 'failed')?.port ?? STEPS[source.kind].ports[0];
        const node = create(kind, freePlacement(placementFor(source, port, s.sizes), s.nodes, s.sizes), { source: sourceId, port });
        editor.openInspector(node.id, 'build');
        requestAnimationFrame(() => reveal(node));
    }

    function openNode(id: string): void {
        editor.openInspector(id);
        focusNode(id);
    }

    // Window and wheel listeners are set up once; they call the latest handlers.
    const latest = useRef({ fitView, onWheel, onKeydown });
    useEffect(() => {
        latest.current = { fitView, onWheel, onKeydown };
    });

    useImperativeHandle(ref, () => ({ fitView: (fit) => latest.current.fitView(fit) }), []);

    useEffect(() => {
        const el = container.current;
        const wheel = (event: WheelEvent) => latest.current.onWheel(event);
        const keydown = (event: KeyboardEvent) => latest.current.onKeydown(event);
        el?.addEventListener('wheel', wheel, { passive: false });
        window.addEventListener('keydown', keydown);
        const frame = requestAnimationFrame(() => latest.current.fitView({ animate: false }));

        return () => {
            el?.removeEventListener('wheel', wheel);
            window.removeEventListener('keydown', keydown);
            stopTracking.current?.();
            cancelAnimationFrame(frame);
            cancelAnimationFrame(animation.current);
        };
    }, []);

    useWatch(readOnly, () => {
        requestAnimationFrame(() => latest.current.fitView());
    });

    const snapKey = palette?.snap ? `${palette.snap.source.id}:${palette.snap.port}` : null;

    const preview: EdgePreview | null = (() => {
        if (link) {
            const source = nodes.find((n) => n.id === link.source);
            if (!source) return null;
            const goal = link.target ? nodes.find((n) => n.id === link.target) : undefined;
            const port = link.port ?? portFromPointer(source, link.pointer.x);

            return {
                from: outAnchor(source, nodeHeight(source, sizes), port).point,
                to: goal ? inAnchor(goal, nodeHeight(goal, sizes)).point : link.pointer,
            };
        }
        if (palette?.snap && palette.placement) {
            return { from: palette.snap.point, to: { x: palette.placement.x + NODE_WIDTH / 2, y: palette.placement.y } };
        }

        return null;
    })();

    const interacting = Boolean(palette || link || draggingNode || panning);

    const gridSize = GRID_SIZE * view.zoom * (view.zoom < 0.5 ? 2 : 1);
    const gridStyle = {
        backgroundSize: `${gridSize}px ${gridSize}px`,
        backgroundPosition: `calc(50% + ${view.x + 11 * view.zoom}px) ${view.y + 11 * view.zoom}px`,
    };

    const showPicker = !readOnly && inspector === null;

    return (
        <div
            ref={container}
            role="application"
            aria-roledescription="workflow canvas"
            aria-label={trans('Workflow canvas')}
            className="wf-root relative min-h-0 flex-1 touch-none overflow-hidden bg-surface-main font-ui select-none [--wf-dot:rgb(0_0_0/0.12)] [--wf-handle:#ffffff] [--wf-port-ring:#f4f4f4] [--wf-port:#b8b8b8] [--wf-wire-hover:#9a9a9a] [--wf-wire:#c6c6c6] dark:[--wf-dot:rgb(255_255_255/0.1)] dark:[--wf-handle:#1f1f1f] dark:[--wf-port-ring:#131313] dark:[--wf-port:#4a4a4a] dark:[--wf-wire-hover:#5c5c5c] dark:[--wf-wire:#3c3c3c]"
            onPointerDown={onCanvasPointerdown}
        >
            <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle,var(--wf-dot)_0.8px,transparent_1.2px)]" style={gridStyle} aria-hidden="true" />

            <div className="absolute top-0 left-1/2 origin-top-left" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.zoom})` }}>
                <WorkflowEdges
                    nodes={nodes}
                    edges={edges}
                    sizes={sizes}
                    selection={selection}
                    snapKey={snapKey}
                    targetKey={interacting ? null : targetKey}
                    preview={preview}
                    run={run}
                    readOnly={readOnly}
                    onEdgePointerdown={onEdgePointerdown}
                    onEndpointPointerdown={startLink}
                    onDeleteEdge={() => editor.removeSelection()}
                />

                {palette?.snap && palette.placement ? (
                    <div
                        aria-hidden="true"
                        className="pointer-events-none absolute top-0 left-0 h-[86px] w-[214px] rounded-[19px] border border-dashed border-edge-checkbox-hover bg-black/[0.03] dark:bg-white/[0.03]"
                        style={{ translate: `${palette.placement.x}px ${palette.placement.y}px` }}
                    />
                ) : null}

                {nodes.map((node) => (
                    <WorkflowNodeCard
                        key={node.id}
                        node={node}
                        selected={selection?.type === 'node' && selection.id === node.id}
                        targeted={link?.target === node.id}
                        dragging={draggingNode === node.id}
                        runState={editor.runState(node.id)}
                        problem={problems[node.id] ?? null}
                        editing={inspector?.nodeId === node.id}
                        readOnly={readOnly}
                        visual={nodeVisual(node, options)}
                        subtitle={nodeSubtitle(node, options)}
                        onNodePointerdown={onNodePointerdown}
                        onOpen={openNode}
                    />
                ))}
            </div>

            {showPicker ? <StepPicker ref={pickerEl} targetLabel={targetLabel} draggingKind={palette?.kind ?? null} onItemPointerdown={onItemPointerdown} onAdd={addToNextSlot} /> : null}

            <NodePanel options={options} webhookUrl={webhookUrl} twoFactor={twoFactor} problems={problems} onFocus={focusNode} onAppend={appendTo} onRotateWebhook={() => onRotateWebhook?.()} />

            <div
                role="toolbar"
                aria-label={trans('Canvas')}
                data-canvas-overlay
                className="absolute bottom-5 left-1/2 z-20 flex max-w-[calc(100%-40px)] -translate-x-1/2 items-center gap-1 overflow-x-auto rounded-[12px] border-[0.5px] border-[#e0e0e0] bg-white p-1.5 shadow-[0_10px_24px_-6px_rgb(0_0_0/0.45),0_1px_2px_rgb(0_0_0/0.5)] dark:border-[#2c2c2c] dark:bg-[#1a1a1a]"
                onPointerDown={(e) => e.stopPropagation()}
            >
                {dock ? (
                    <>
                        {dock}
                        <span className="h-[18px] w-[0.5px] shrink-0 bg-edge-control" aria-hidden="true" />
                    </>
                ) : null}
                <button type="button" className={cn(dockButton, 'w-8 px-0!')} aria-label={trans('Zoom out')} disabled={view.zoom <= MIN_ZOOM + 0.001} onClick={() => zoomBy(1 / ZOOM_STEP)}>
                    −
                </button>
                <button
                    type="button"
                    className={cn(dockButton, 'min-w-[60px] tabular-nums')}
                    title={trans('Back to 100%')}
                    onClick={() =>
                        animateView((current) => {
                            const rect = bounds();

                            return zoomAround(current, 1, rect.width / 2, rect.height / 2, rect.width);
                        })
                    }
                >
                    {Math.round(view.zoom * 100)}%
                </button>
                <button type="button" className={cn(dockButton, 'w-8 px-0!')} aria-label={trans('Zoom in')} disabled={view.zoom >= MAX_ZOOM - 0.001} onClick={() => zoomBy(ZOOM_STEP)}>
                    +
                </button>
                <span className="h-[18px] w-[0.5px] shrink-0 bg-edge-control" aria-hidden="true" />
                <button type="button" className={dockButton} title={trans('Fit the workflow on screen')} onClick={() => fitView()}>
                    {trans('Fit')}
                </button>
                {!readOnly ? (
                    <button type="button" className={dockButton} title={trans('Line the steps up')} onClick={tidyUp}>
                        {trans('Tidy up')}
                    </button>
                ) : null}
            </div>

            {children}

            {interacting ? <div aria-hidden="true" className={cn('fixed inset-0 z-40', link ? 'cursor-crosshair' : 'cursor-grabbing')} /> : null}

            {palette ? (
                <div
                    aria-hidden="true"
                    className="pointer-events-none fixed top-0 left-0 z-50"
                    style={{ translate: `${palette.clientX - (NODE_WIDTH / 2) * view.zoom}px ${palette.clientY - (NODE_HEIGHT / 2) * view.zoom}px` }}
                >
                    <div
                        className={cn(
                            'flex h-[86px] w-[214px] origin-top-left flex-col rounded-[19px] border-[0.5px] border-[#262626] bg-[#101010] p-[5px] opacity-90 shadow-[0_12px_32px_rgb(0_0_0/0.5)] transition-opacity duration-150',
                            palette.snap && 'opacity-50!',
                        )}
                        style={{ scale: String(view.zoom) }}
                    >
                        <div className="flex flex-1 items-center gap-3 rounded-[14px] border-[0.5px] border-[#2e2e2e] bg-[linear-gradient(164.5deg,#222222_14.286%,#161616_85.714%)] px-4">
                            {STEPS[palette.kind].kind === 'agent' ? (
                                <BrandLogo name="claude" size={22} />
                            ) : (
                                <FilledIcon name={nodeVisual({ id: '', kind: palette.kind, x: 0, y: 0, title: '', description: '', rules: {} }, options).icon} size={22} className="text-[#ededed]" />
                            )}
                            <span className="flex min-w-0 flex-col">
                                <span className="truncate text-[13.5px]/[18px] font-medium text-[#ededed]">{STEPS[palette.kind].title}</span>
                                <span className="truncate text-[12px]/4 text-[#9a9a9a]">{STEPS[palette.kind].description}</span>
                            </span>
                        </div>
                    </div>
                </div>
            ) : null}
        </div>
    );
}
