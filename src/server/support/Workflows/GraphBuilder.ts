/**
 * App\Support\Workflows\GraphBuilder (app/Support/Workflows/GraphBuilder.php): builds a
 * workflow graph node by node, for templates.
 */
import { Str } from '@/server/laravel/str';
import { type Graph, WorkflowSteps } from './WorkflowSteps';

export class GraphBuilder {
    private nodes: Record<string, unknown>[] = [];
    private edges: Record<string, unknown>[] = [];

    node(kind: string, x: number, y: number, title: string, description: string, rules: Record<string, unknown>, from: string | null = null, port = 'out'): string {
        const id = Str.random(12).toLowerCase();
        this.nodes.push({ id, kind, x: x - 200, y, title, description, rules: Object.fromEntries(Object.entries(rules).filter(([, v]) => v !== null && v !== undefined)) });
        if (from !== null) {
            this.edges.push({ id: Str.random(12).toLowerCase(), source: from, port, target: id });
        }

        return id;
    }

    graph(): Graph {
        return WorkflowSteps.clean({ nodes: this.nodes, edges: this.edges });
    }
}
