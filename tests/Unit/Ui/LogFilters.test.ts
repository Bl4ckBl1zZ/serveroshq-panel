import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { markLogVisit } from '@/ui/app/boot';
import { DropdownMenu } from '@/ui/components/ui/dropdown-menu';
import Logs, { LogServiceTrigger, needsLiteralConfirmation, nextLogFilters } from '@/ui/pages/workspace/Logs';

const current = { machine: 3, service: 'web', level: null, range: '1h', q: 'foo' };

test('a level change superseding a delayed search still filters the displayed query', () => {
    const next = nextLogFilters(current, ' bar ', { level: 'error' });
    expect(next).toEqual({ ...current, q: 'bar', level: 'error' });
    expect(nextLogFilters(next, 'bar', { q: null })).toEqual({ ...next, q: null });
    expect(nextLogFilters(next, '   ', { level: null })).toEqual({ ...current, q: null });
});

test('a search keeps a pending machine switch and clears the previous service unless explicitly chosen', () => {
    const pending = nextLogFilters(current, 'foo', { machine: 4 });
    expect(nextLogFilters(pending, 'foo', { q: 'bar' })).toEqual({ ...current, q: 'bar', machine: 4, service: null });
    expect(nextLogFilters(current, 'foo', { machine: 4, service: 'php' })).toEqual({ ...current, machine: 4, service: 'php' });
    expect(current).toMatchObject({ machine: 3, service: 'web' });
});

test('overlong searches keep the previous query and the server counts Unicode code points', () => {
    const limit = '🍐'.repeat(200);
    expect(nextLogFilters(current, limit, { level: 'warn' })).toEqual({ ...current, level: 'warn', q: limit });
    expect(nextLogFilters(current, limit + 'x', { level: 'error' })).toEqual({ ...current, level: 'error' });
});

test('a machine switch disables the menu trigger itself as well as the service button', () => {
    const trigger = (disabled: boolean) => renderToStaticMarkup(createElement(DropdownMenu, null, createElement(LogServiceTrigger, { name: 'web', disabled })));
    const pending = trigger(true);
    expect(pending).toContain(' disabled=""');
    expect(pending).toContain('data-disabled=""');
    expect(trigger(false)).not.toContain('disabled=""');
});

test('pasted queries match request trimming before checking length and keep internal marks', () => {
    const query = 'a\u200Bb' + 'z'.repeat(197);
    expect(nextLogFilters(current, '\u200E' + query + '\u200B ', {}).q).toBe(query);
    expect(nextLogFilters(current, '\u200E \u200B', {}).q).toBeNull();
    expect(nextLogFilters(current, '\uFEFF\nerror\u200B', {}).q).toBe('error');
});

test('long internal spaces are significant and only outside padding is removed', () => {
    const spaces = ' '.repeat(25_000);
    expect(nextLogFilters(current, 'a' + spaces + 'b', {}).q).toBe(current.q);
    expect(nextLogFilters(current, spaces + 'a b' + spaces, {}).q).toBe('a b');
});

test('plain and partial Inertia log visits identify the matcher without changing other requests', () => {
    const origin = 'https://panel.test';
    const headers = { 'X-Example': 'keep' };
    const prepare = (path: string, method = 'get') => {
        const visit = { method, url: new URL(path, origin), headers };
        markLogVisit(visit, origin);
        return visit.headers;
    };
    expect(prepare('/acme/logs?q=web_01')).toEqual({ 'X-Example': 'keep', 'X-Log-Literal': '1' });
    expect(prepare('/logs/')).toEqual({ 'X-Example': 'keep', 'X-Log-Literal': '1' });
    expect(prepare('/acme/logs', 'delete')).toEqual({ 'X-Example': 'keep' });
    expect(prepare('/acme/machines')).toEqual({ 'X-Example': 'keep' });
    expect(prepare('https://other.test/acme/logs')).toEqual({ 'X-Example': 'keep' });
    expect(headers).toEqual({ 'X-Example': 'keep' });
});

test('compatible history from the original viewer carries only its original delete flag', () => {
    const filters = { ...current, q: 'request_id', literalSearch: true };
    const restored = (canDelete: boolean, canDeleteLiteral?: boolean) =>
        Logs({ filters, canDelete, canDeleteLiteral } as Parameters<typeof Logs>[0]).props.canDelete;
    expect(restored(true)).toBe(true);
    expect(restored(false)).toBe(false);
    expect(restored(true, false)).toBe(false);
    expect(restored(false, true)).toBe(true);
});

test('only ambiguous matching previews require a versioned log deletion', () => {
    for (const q of [null, 'foo', '50%', 'request_id', 'C:\\work']) {
        const filters = { ...current, q };
        expect(needsLiteralConfirmation(filters, [])).toBe(q !== null && q !== 'foo');
        expect(needsLiteralConfirmation(filters, [2, 5])).toBe(false);
    }
});
