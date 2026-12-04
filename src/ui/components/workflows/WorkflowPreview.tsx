/** resources/js/components/workflows/WorkflowPreview.vue */
import { useState } from 'react';
import type { Graph, Options } from './kinds';
import { WorkflowEditorProvider, createWorkflowEditor } from './useWorkflowEditor';
import WorkflowCanvas from './WorkflowCanvas';

export default function WorkflowPreview({ graph, options }: { graph: Graph; options: Options }) {
    const [editor] = useState(() => createWorkflowEditor(graph, false));

    return (
        <WorkflowEditorProvider editor={editor}>
            <div className="relative flex h-[calc(100dvh-240px)] min-h-[520px] flex-col overflow-hidden rounded-[12px] border border-(--ds-border)">
                <WorkflowCanvas options={options} webhookUrl={null} twoFactor={false} problems={{}} />
            </div>
        </WorkflowEditorProvider>
    );
}
