/** resources/js/components/integrations/useOperation.ts */
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Operation } from '@/ui/components/integrations/integrations';
import { sendJson } from '@/ui/components/integrations/integrations';
import { onWorkspace } from '@/ui/lib/workspaceRoute';
import operationRoutes from '@/ui/routes/workspace/integrations/operations';

const ACTIVE = ['queued', 'running'];

export function operationActive(operation: Operation | null): boolean {
    return operation !== null && ACTIVE.includes(operation.state);
}

/**
 * Follows a cloud operation: while it's queued or running, asks for it again
 * every 3 seconds. `setOperation` is Vue's `operation.value = x`.
 */
export function useOperation(
    slug: () => string,
    initial: Operation | null = null,
    onFinish?: (operation: Operation) => void,
): {
    operation: Operation | null;
    setOperation: (operation: Operation | null) => void;
    follow: (op: Operation) => void;
} {
    const [operation, setOperationState] = useState<Operation | null>(initial);
    // Bumped to poll again when an answer didn't change the operation.
    const [attempt, setAttempt] = useState(0);
    const latest = useRef<Operation | null>(initial);
    const slugRef = useRef(slug);
    const finishRef = useRef(onFinish);
    useEffect(() => {
        slugRef.current = slug;
        finishRef.current = onFinish;
    });

    const setOperation = useCallback((op: Operation | null) => {
        latest.current = op;
        setOperationState(op);
    }, []);

    const follow = useCallback((op: Operation) => setOperation(op), [setOperation]);

    useEffect(() => {
        const current = operation;
        if (!current || !operationActive(current)) return;
        let cancelled = false;
        const timer = setTimeout(async () => {
            const result = await sendJson<{ operation: Operation }>(
                'GET',
                onWorkspace(
                    operationRoutes.show({
                        workspace: slugRef.current(),
                        integration: current.integrationId,
                        operation: current.id,
                    }),
                ).url,
            );
            if (cancelled) return;
            if (result.ok && latest.current?.id === current.id) {
                setOperation(result.data.operation);
                if (!operationActive(result.data.operation)) {
                    finishRef.current?.(result.data.operation);
                }
            } else {
                setAttempt((n) => n + 1);
            }
        }, 3000);

        return () => {
            cancelled = true;
            clearTimeout(timer);
        };
    }, [operation, attempt, setOperation]);

    return { operation, setOperation, follow };
}
