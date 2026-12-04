/**
 * resources/js/components/workflows/useWorkflowEditor.ts
 *
 * Vue kept the editor in refs that any component read and wrote. Here it is an
 * external store: `createWorkflowEditor()` once per page (useState), provided
 * with <WorkflowEditorProvider>. `useWorkflowEditor()` returns the store (stable;
 * handlers read `editor.getState()` so they always see the latest values) and
 * `useEditorState(selector)` subscribes a component to one slice of it. A
 * selector returns a stored value or a primitive, never a new array or object.
 */
import { createContext, createElement, use, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { DEFAULT_VIEW } from './geometry';
import type { View } from './geometry';
import { LARAVEL_STEPS, STEPS } from './kinds';
import type { Graph, PortId, Run, StepKind, WorkflowEdge, WorkflowNode } from './kinds';

export type Selection = { type: 'node' | 'edge'; id: string } | null;

export type InspectorTab = 'build' | 'status' | 'logs';

export type EditorState = {
    nodes: WorkflowNode[];
    edges: WorkflowEdge[];
    /** Measured node heights (none are measured yet: every node is NODE_HEIGHT). */
    sizes: Record<string, number>;
    view: View;
    selection: Selection;
    inspector: { nodeId: string; tab: InspectorTab } | null;
    past: Graph[];
    future: Graph[];
    run: Run | null;
    pendingPort: { source: string; port: PortId } | null;
    readOnly: boolean;
    /** Whether the graph differs from the last save. */
    dirty: boolean;
    /** The edges the run went along. */
    traversed: string[];
};

const HISTORY_LIMIT = 100;

function createId(): string {
    return (crypto.randomUUID?.() ?? `${Date.now()}${Math.random()}`).replace(/[^a-z0-9]/gi, '').slice(0, 16);
}

function sameView(a: View, b: View): boolean {
    return a.x === b.x && a.y === b.y && a.zoom === b.zoom;
}

export function createWorkflowEditor(initial: Graph, readOnly: boolean) {
    let savedJson = JSON.stringify(serialise(initial));
    let state: EditorState = {
        nodes: clone(initial.nodes),
        edges: clone(initial.edges),
        sizes: {},
        view: { ...DEFAULT_VIEW },
        selection: null,
        inspector: null,
        past: [],
        future: [],
        run: null,
        pendingPort: null,
        readOnly,
        dirty: false,
        traversed: [],
    };
    const listeners = new Set<() => void>();

    function getState(): EditorState {
        return state;
    }

    function subscribe(listener: () => void): () => void {
        listeners.add(listener);

        return () => listeners.delete(listener);
    }

    function isDirty(nodes: WorkflowNode[], edges: WorkflowEdge[]): boolean {
        return JSON.stringify(serialise({ nodes, edges })) !== savedJson;
    }

    /** Writes fields and tells the components that read them. */
    function set(patch: Partial<Omit<EditorState, 'dirty' | 'traversed'>>): void {
        const next = { ...state, ...patch };
        if (patch.nodes !== undefined || patch.edges !== undefined) next.dirty = isDirty(next.nodes, next.edges);
        if (patch.run !== undefined) next.traversed = Object.values(next.run?.steps ?? {}).flatMap((s) => s.edges ?? []);
        state = next;
        listeners.forEach((l) => l());
    }

    function setView(view: View): void {
        if (!sameView(view, state.view)) set({ view });
    }

    function setReadOnly(value: boolean): void {
        if (value !== state.readOnly) set({ readOnly: value });
    }

    function snapshot(): Graph {
        return { nodes: clone(state.nodes), edges: clone(state.edges) };
    }

    function checkpoint(): void {
        set({ past: [...state.past, snapshot()].slice(-HISTORY_LIMIT), future: [] });
    }

    function addNode(node: WorkflowNode, link?: { source: string; port: PortId } | null): void {
        if (state.readOnly) return;
        checkpoint();
        set({
            nodes: [...state.nodes, node],
            edges: link
                ? [...state.edges.filter((e) => !(e.source === link.source && e.port === link.port)), { id: createId(), source: link.source, port: link.port, target: node.id }]
                : state.edges,
            selection: { type: 'node', id: node.id },
            pendingPort: null,
        });
    }

    function createNode(kind: StepKind, x: number, y: number): WorkflowNode {
        const step = STEPS[kind];

        return {
            id: createId(),
            kind,
            x: Math.round(x),
            y: Math.round(y),
            title: step.title,
            description: step.description,
            rules: defaultRules(kind),
            fresh: true,
        };
    }

    function patchNode(id: string, patch: (node: WorkflowNode) => Partial<WorkflowNode>): void {
        let changed = false;
        const nodes = state.nodes.map((n) => {
            if (n.id !== id) return n;
            changed = true;

            return { ...n, ...patch(n) };
        });
        if (changed) set({ nodes });
    }

    function moveNode(id: string, x: number, y: number): void {
        const node = state.nodes.find((n) => n.id === id);
        if (!node || (node.x === x && node.y === y)) return;
        patchNode(id, () => ({ x, y }));
    }

    function updateNode(id: string, patch: Partial<WorkflowNode>): void {
        if (state.readOnly) return;
        patchNode(id, () => patch);
    }

    function setRule(id: string, key: string, value: string | number | boolean | null): void {
        if (state.readOnly) return;
        patchNode(id, (node) => ({ rules: { ...node.rules, [key]: value } }));
    }

    function connect(source: string, port: PortId, target: string): void {
        if (state.readOnly || source === target) return;
        const targetNode = state.nodes.find((n) => n.id === target);
        if (!targetNode || targetNode.kind === 'trigger') return;
        if (state.edges.some((e) => e.source === source && e.port === port && e.target === target)) return;
        checkpoint();
        const edge = { id: createId(), source, port, target };
        set({ edges: [...state.edges, edge], selection: { type: 'edge', id: edge.id } });
    }

    function removeNode(id: string): void {
        if (state.readOnly) return;
        const node = state.nodes.find((n) => n.id === id);
        if (!node || node.kind === 'trigger') return;
        checkpoint();
        set({
            nodes: state.nodes.filter((n) => n.id !== id),
            edges: state.edges.filter((e) => e.source !== id && e.target !== id),
            selection: state.selection?.id === id ? null : state.selection,
            inspector: state.inspector?.nodeId === id ? null : state.inspector,
        });
    }

    function removeSelection(): void {
        const current = state.selection;
        if (!current || state.readOnly) return;
        if (current.type === 'node') {
            removeNode(current.id);

            return;
        }
        checkpoint();
        set({ edges: state.edges.filter((e) => e.id !== current.id), selection: null });
    }

    function undo(): void {
        const previous = state.past.at(-1);
        if (!previous || state.readOnly) return;
        set({
            future: [snapshot(), ...state.future],
            past: state.past.slice(0, -1),
            nodes: previous.nodes,
            edges: previous.edges,
            selection: null,
        });
    }

    function redo(): void {
        const next = state.future[0];
        if (!next || state.readOnly) return;
        set({
            past: [...state.past, snapshot()],
            future: state.future.slice(1),
            nodes: next.nodes,
            edges: next.edges,
            selection: null,
        });
    }

    function openInspector(nodeId: string, tab?: InspectorTab): void {
        set({
            inspector: { nodeId, tab: tab ?? state.inspector?.tab ?? (state.readOnly ? 'status' : 'build') },
            selection: { type: 'node', id: nodeId },
        });
    }

    function replace(graph: Graph): void {
        set({
            nodes: clone(graph.nodes),
            edges: clone(graph.edges),
            selection: null,
            inspector: null,
            past: [],
            future: [],
        });
    }

    function markSaved(graph: Graph = snapshot()): void {
        savedJson = JSON.stringify(serialise(graph));
        const dirty = isDirty(state.nodes, state.edges);
        if (dirty !== state.dirty) {
            state = { ...state, dirty };
            listeners.forEach((l) => l());
        }
    }

    function runState(id: string): string {
        const step = state.run?.steps[id];
        if (!state.run) return 'idle';
        if (!step) return 'skipped';

        return step.state;
    }

    return {
        getState,
        subscribe,
        set,
        setView,
        setReadOnly,
        checkpoint,
        addNode,
        createNode,
        moveNode,
        updateNode,
        setRule,
        connect,
        removeNode,
        removeSelection,
        undo,
        redo,
        openInspector,
        replace,
        markSaved,
        runState,
        snapshot,
        serialise: () => serialise(snapshot()),
    };
}

export type WorkflowEditor = ReturnType<typeof createWorkflowEditor>;

const EditorContext = createContext<WorkflowEditor | null>(null);

/** Vue's provideWorkflowEditor(). */
export function WorkflowEditorProvider({ editor, children }: { editor: WorkflowEditor; children?: ReactNode }) {
    return createElement(EditorContext, { value: editor }, children);
}

export function useWorkflowEditor(): WorkflowEditor {
    const editor = use(EditorContext);
    if (!editor) throw new Error('No workflow editor provided.');

    return editor;
}

/** Subscribes to one slice of the editor: re-renders when it changes. */
export function useEditorState<T>(selector: (state: EditorState) => T): T {
    const editor = useWorkflowEditor();
    const read = () => selector(editor.getState());

    return useSyncExternalStore(editor.subscribe, read, read);
}

function clone<T>(value: T): T {
    return JSON.parse(JSON.stringify(value)) as T;
}

function serialise(graph: Graph): Graph {
    return {
        nodes: graph.nodes.map(({ fresh: _fresh, ...node }) => ({
            ...node,
            rules: { ...node.rules },
        })),
        edges: graph.edges.map((e) => ({ ...e })),
    };
}

export function defaultRules(kind: StepKind): WorkflowNode['rules'] {
    switch (kind) {
        case 'trigger':
            return { event: 'manual' };
        case 'release':
            return {
                path: '',
                user: 'www-data',
                repo: '',
                branch: 'main',
                steps: JSON.stringify(LARAVEL_STEPS),
                mode: 'atomic',
                shared: '.env\nstorage',
                trim: 'node_modules',
                keep: 3,
            };
        case 'agent':
            return {
                agent: 'claude',
                prompt: '',
                repo: '',
                branch: 'main',
                pull_request: true,
                minutes: 20,
            };
        case 'check_monitor':
            return { timeout: 5 };
        case 'http':
            return { method: 'POST', url: '' };
        case 'n8n':
            return { integration: '', workflow: '', wait: 'no', minutes: 30 };
        case 'alert':
            return {
                subject: '{{workflow}}: {{trigger}}',
                message: '',
                tone: 'bad',
            };
        case 'wait':
            return { minutes: 2 };
        case 'branch':
            return { condition: 'trigger_field', field: '', value: '' };
        default:
            return {};
    }
}
