/**
 * App\Mcp\Tools\Workflow\GraphInput: checks a graph given to update_workflow, names what's
 * wrong with it, fills in titles and descriptions, and lays out nodes given no position.
 */
import { mbStrlen } from '@/server/support/Ai/php';
import { trim as phpTrim } from '@/server/laravel/php';
import { AgentSpec } from '@/server/support/Workflows/AgentSpec';
import { WorkflowSteps, type Graph } from '@/server/support/Workflows/WorkflowSteps';
import { ToolError } from '../../ToolError';
import { WorkflowReference } from './WorkflowReference';

type Row = Record<string, unknown>;

const SHOWN = 12;

/** The longest string each rule keeps (as WorkflowSteps keeps them); everything else keeps 300 characters. */
const ruleLength = (key: string): number => {
    switch (key) {
        case 'steps':
            return 6000;
        case 'prompt':
            return AgentSpec.MAX_PROMPT;
        case 'body':
        case 'command':
        case 'message':
        case 'setup':
        case 'check':
            return 2000;
        default:
            return 300;
    }
};

const isObject = (v: unknown): v is Row => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A PHP array that isn't a non-empty list: an object, or []. */
const isMap = (v: unknown): boolean => isObject(v) || (Array.isArray(v) && v.length === 0);

const isScalar = (v: unknown) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

/** PHP string interpolation of a scalar. */
const s = (v: unknown): string => (v === true ? '1' : v === false || v === null || v === undefined ? '' : String(v));

/** PHP isset(): present and not null. */
const isset = (row: Row, key: string) => row[key] !== undefined && row[key] !== null;

const ID = /^[A-Za-z0-9_-]{1,64}$/;

export const GraphInput = {
    phpClass: 'App\\Mcp\\Tools\\Workflow\\GraphInput',

    prepare(graph: unknown): Graph {
        if (!isMap(graph)) {
            throw new ToolError('graph must be an object: {"nodes": [...], "edges": [...]}. get_workflow_reference describes it.');
        }
        const g = (Array.isArray(graph) ? {} : graph) as Row;
        const nodes = g.nodes ?? null;
        const edges = g.edges ?? [];
        if (!Array.isArray(nodes)) {
            throw new ToolError('graph.nodes must be a list of steps, the trigger included.');
        }
        if (!Array.isArray(edges)) {
            throw new ToolError('graph.edges must be a list of {source, port, target}.');
        }
        if (nodes.length > WorkflowSteps.MAX_NODES) {
            throw new ToolError('A workflow can have up to ' + WorkflowSteps.MAX_NODES + ' steps; this graph has ' + nodes.length + '.');
        }
        if (edges.length > WorkflowSteps.MAX_EDGES) {
            throw new ToolError('A workflow can have up to ' + WorkflowSteps.MAX_EDGES + ' edges; this graph has ' + edges.length + '.');
        }

        const errors: string[] = [];
        const kinds = new Map<string, string>();
        let triggers = 0;
        nodes.forEach((raw: unknown, i: number) => {
            let at = `nodes[${i}]`;
            if (!isMap(raw)) {
                errors.push(`${at} must be an object.`);

                return;
            }
            const node = (Array.isArray(raw) ? {} : raw) as Row;
            const id = node.id ?? null;
            if (typeof id !== 'string' || !ID.test(id)) {
                errors.push(`${at}.id must be 1–64 letters, digits, “-” or “_”.`);

                return;
            }
            at = `step “${id}”`;
            if (kinds.has(id)) {
                errors.push(`Two steps have the id “${id}”.`);

                return;
            }
            const kind = node.kind ?? null;
            if (typeof kind !== 'string' || !Object.hasOwn(WorkflowSteps.PORTS, kind)) {
                errors.push(`${at}: kind must be one of ` + Object.keys(WorkflowSteps.PORTS).join(', ') + '.');

                return;
            }
            kinds.set(id, kind);
            if (kind === 'trigger' && ++triggers === 2) {
                errors.push('A workflow has one trigger; this graph has more.');
            }
            for (const [field, max] of [
                ['title', 80],
                ['description', 280],
            ] as const) {
                if (isset(node, field) && (typeof node[field] !== 'string' || mbStrlen(phpTrim(node[field] as string)) > max)) {
                    errors.push(`${at}: ${field} must be text of up to ${max} characters.`);
                }
            }
            for (const field of ['x', 'y']) {
                if (isset(node, field) && typeof node[field] !== 'number') {
                    errors.push(`${at}: ${field} must be a number.`);
                }
            }
            const rules = node.rules ?? [];
            if (!isMap(rules)) {
                errors.push(`${at}: rules must be an object of settings.`);

                return;
            }
            for (const [key, value] of Object.entries(Array.isArray(rules) ? {} : (rules as Row))) {
                let max = 0;
                if (!/^[a-z_]{1,32}$/.test(key)) {
                    errors.push(`${at}: “${key}” isn’t a rule name (lowercase letters and “_”).`);
                } else if (!isScalar(value) && value !== null) {
                    errors.push(`${at}: rules.${key} must be a string, number, boolean or null.`);
                } else if (typeof value === 'string' && mbStrlen(value) > (max = ruleLength(key))) {
                    errors.push(`${at}: rules.${key} is longer than ${max} characters.`);
                }
            }
        });

        edges.forEach((raw: unknown, i: number) => {
            const at = `edges[${i}]`;
            if (!isMap(raw)) {
                errors.push(`${at} must be an object.`);

                return;
            }
            const edge = (Array.isArray(raw) ? {} : raw) as Row;
            const source = edge.source ?? null;
            const target = edge.target ?? null;
            const port = edge.port ?? 'out';
            if (typeof source !== 'string' || !kinds.has(source)) {
                errors.push(`${at}: source must be the id of a step in nodes.`);

                return;
            }
            if (typeof target !== 'string' || !kinds.has(target)) {
                errors.push(`${at}: target must be the id of a step in nodes.`);

                return;
            }
            const sourceKind = kinds.get(source)!;
            if (source === target) {
                errors.push(`${at}: a step can’t lead to itself.`);
            } else if (kinds.get(target) === 'trigger') {
                errors.push(`${at}: nothing can lead into the trigger.`);
            } else if (typeof port !== 'string' || !WorkflowSteps.PORTS[sourceKind].includes(port)) {
                errors.push(`${at}: a ${sourceKind} step leaves by ` + WorkflowSteps.PORTS[sourceKind].join(' or ') + ', not “' + (isScalar(port) ? s(port) : '?') + '”.');
            }
            if (isset(edge, 'id') && (typeof edge.id !== 'string' || !ID.test(edge.id))) {
                errors.push(`${at}: id must be 1–64 letters, digits, “-” or “_” (or left out).`);
            }
        });

        if (errors.length > 0) {
            const shown = errors.slice(0, SHOWN);
            const more = errors.length - shown.length;

            throw new ToolError(
                'The graph wasn’t saved: ' + shown.join(' ') + (more > 0 ? ` (and ${more} more)` : '') + ' get_workflow_reference describes steps, ports and rules.',
            );
        }

        return GraphInput.layout({
            nodes: (nodes as Row[]).map((node) => {
                const kind = node.kind as string;
                return {
                    ...node,
                    title: 'title' in node && node.title !== null ? node.title : (WorkflowReference.STEP_WORDS[kind]?.[1] ?? ''),
                    description: 'description' in node && node.description !== null ? node.description : (WorkflowReference.STEP_WORDS[kind]?.[2] ?? ''),
                    rules: node.rules ?? [],
                };
            }),
            edges: (edges as Row[]).map((edge) => ({ ...edge, port: edge.port ?? 'out' })),
        } as unknown as Graph);
    },

    layout(graph: Graph): Graph {
        const placed = (node: Row) => isset(node, 'x') && isset(node, 'y');
        if (graph.nodes.every((n) => placed(n))) {
            return graph;
        }

        const depth = new Map<string, number>();
        const queue: string[] = [];
        for (const node of graph.nodes) {
            if (node.kind === 'trigger') {
                depth.set(node.id, 0);
                queue.push(node.id);
            }
        }
        let id: string | undefined;
        while ((id = queue.shift()) !== undefined) {
            for (const edge of graph.edges) {
                if (edge.source === id && !depth.has(edge.target)) {
                    depth.set(edge.target, depth.get(id)! + 1);
                    queue.push(edge.target);
                }
            }
        }
        const bottom = (depth.size === 0 ? -1 : Math.max(...depth.values())) + 1;

        const rows = new Map<number, number[]>();
        graph.nodes.forEach((node, i) => {
            if (!placed(node)) {
                const row = depth.get(node.id) ?? bottom;
                rows.set(row, [...(rows.get(row) ?? []), i]);
            }
        });
        const nodes = [...graph.nodes];
        for (const [row, indexes] of rows) {
            const count = indexes.length;
            indexes.forEach((i, n) => {
                nodes[i] = { ...nodes[i], x: Math.round((n - (count - 1) / 2) * 440) - 200, y: row * 200 };
            });
        }

        return { ...graph, nodes };
    },
};
