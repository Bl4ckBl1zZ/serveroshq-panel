/** The v-answer directive and onProseClick of resources/js/components/workspace/AssistantPanel.vue */
import { useLayoutEffect, useRef } from 'react';
import type { MouseEvent } from 'react';
import { showAnswer } from '@/ui/lib/codeCopy';
import type { createCodeCopier } from '@/ui/lib/codeCopy';
import { trans } from '@/ui/lib/i18n';
import { router } from '@/ui/lib/inertia';
import { renderMarkdownNodes } from '@/ui/lib/markdown';
import { pagePath } from '@/ui/lib/pagePath';

export function codeLabels() {
    return {
        copy: trans('Copy code'),
        copied: trans('Copied'),
    };
}

/**
 * An answer goes in as DOM nodes, not as an HTML string like
 * dangerouslySetInnerHTML: nothing can edit the HTML after DOMPurify (see
 * showAnswer). React renders the element empty and never touches its children.
 */
export default function AssistantAnswer({ text, index, copier }: { text: string; index: number; copier: ReturnType<typeof createCodeCopier> }) {
    const root = useRef<HTMLDivElement>(null);

    // After every render, like the directive: showAnswer skips an answer it already shows.
    useLayoutEffect(() => {
        if (root.current && showAnswer(root.current, text, String(index), codeLabels(), renderMarkdownNodes)) copier.restore();
    });

    function onClick(event: MouseEvent<HTMLDivElement>) {
        const copyButton = (event.target as Element | null)?.closest('button[data-code-copy]');
        if (copyButton) {
            void copier.copy(copyButton);
            return;
        }
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const link = (event.target as Element | null)?.closest('a[href]');
        const path = link ? pagePath(link.getAttribute('href')) : null;
        if (path && link?.getAttribute('target') !== '_blank') {
            event.preventDefault();
            router.visit(path);
        }
    }

    return <div ref={root} className="assistant-prose text-[13px]/[1.6] text-(--ds-text-secondary)" onClick={onClick} />;
}
