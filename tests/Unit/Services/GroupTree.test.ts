import { expect, test } from 'vitest';
import { ancestry, descendants, groupParents, groupPath } from '@/ui/components/services/groupTree';

const groups = [
    { id: 1, name: 'Main server', groups: [2, 3] },
    { id: 2, name: 'posthog', groups: [4] },
    { id: 3, name: 'convex', groups: [] },
    { id: 4, name: 'plugins' },
    { id: 5, name: 'Other', groups: [99] },
];

test('parents, paths and what sits below a group', () => {
    const parents = groupParents(groups);

    expect([...parents]).toEqual([
        [2, 1],
        [3, 1],
        [4, 2],
    ]);
    expect(ancestry(parents, 4)).toEqual([4, 2, 1]);
    expect([...descendants(parents, 1)].sort()).toEqual([2, 3, 4]);
    expect([...descendants(parents, 3)]).toEqual([]);
    expect(groupPath(groups, parents, 4)).toBe('Main server / posthog / plugins');
});

test('a loop is broken instead of hanging the page', () => {
    const parents = groupParents([
        { id: 1, groups: [2] },
        { id: 2, groups: [1] },
        { id: 3, groups: [3] },
    ]);

    expect(parents.size).toBe(1);
    expect(ancestry(parents, 1).length).toBeLessThanOrEqual(2);
    expect(parents.has(3)).toBe(false);
});
