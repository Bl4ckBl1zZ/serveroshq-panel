/** src/ui/app/history.ts: what an entry keeps when Inertia and the Next router write it. */
import { describe, expect, it } from 'vitest';
import { historyState } from '@/ui/app/history';

const TREE = '__PRIVATE_NEXTJS_INTERNALS_TREE';
const page = { component: 'workspace/Fixes', props: {}, url: '/acme/fixes', version: null };

describe('history entries shared by Inertia and the Next router', () => {
    it('marks an Inertia entry as the router’s, without a tree to fetch on Back', () => {
        expect(historyState({ page, scrollRegions: [] }, null, false)).toEqual({ page, scrollRegions: [], __NA: true });
        // Next's pushState patch copied the tree of the entry it came from: dropped.
        expect(historyState({ page, __NA: true, [TREE]: { tree: ['', {}] } }, null, false)).toEqual({ page, __NA: true });
    });

    it('keeps Inertia’s page when the router replaces the entry', () => {
        const current = { page, scrollRegions: [{ top: 10, left: 0 }], documentScrollPosition: { top: 0, left: 0 }, __NA: true };
        expect(historyState({ __NA: true, [TREE]: { tree: ['', {}] } }, current, true)).toEqual({
            page,
            scrollRegions: [{ top: 10, left: 0 }],
            documentScrollPosition: { top: 0, left: 0 },
            __NA: true,
        });
    });

    it('revalidates cached literal log entries without altering the live page version', () => {
        const literal = { ...page, component: 'workspace/Logs', props: { filters: { literalSearch: true } } };
        const written = historyState({ page: literal }, null, false) as { page: typeof literal };
        expect(written.page.version).not.toBe(literal.version);
        expect(literal.version).toBeNull();
        expect(historyState({ __NA: true }, written, true)).toEqual(written);
        for (const other of [{ ...literal, props: { filters: { q: 'plain' } } }, { ...literal, component: 'workspace/Machines' }]) {
            expect(historyState({ page: other }, null, false)).toEqual({ page: other, __NA: true });
        }
    });

    it('leaves the router’s own entries alone', () => {
        const own = { __NA: true, [TREE]: { tree: ['', {}] } };
        expect(historyState(own, null, true)).toEqual(own);
        expect(historyState(own, { page }, false)).toEqual(own);
        expect(historyState(null, { page }, true)).toBeNull();
    });
});
