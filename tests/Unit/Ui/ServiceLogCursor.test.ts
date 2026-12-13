import { expect, test } from 'vitest';
import { serviceLogCursor, serviceLogPage } from '@/ui/components/service/ServiceLogs';

test('a failed replacement cannot resume after an old row or after zero', () => {
    expect(serviceLogCursor([{ id: 100 }], 'Reload')).toBeNull();
    expect(serviceLogCursor([], 'Reload')).toBeNull();
    expect(serviceLogCursor([], null)).toBe(0);
    expect(serviceLogCursor([{ id: 8 }, { id: 19 }], null)).toBe(19);
});

test('a failed replacement clears rows until a successful full page arrives', () => {
    const lines = [{ id: 2, message: 'new result', at: 1, level: 'info', stream: 'stdout' }];
    const failed = serviceLogPage(false, { lines, message: 'Temporarily offline' });
    expect(failed).toEqual({ lines: [], failed: 'Temporarily offline' });
    expect(serviceLogCursor(failed.lines, failed.failed)).toBeNull();
    expect(serviceLogPage(true, null).failed).toBeTruthy();
    expect(serviceLogPage(true, { lines })).toEqual({ lines, failed: null });
});
