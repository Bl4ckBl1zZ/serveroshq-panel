/** The time a chart's tooltip shows. */
import { expect, test } from 'vitest';
import { stamp } from '@/ui/components/machines/TimeSeriesChart';

test('a daily chart’s tooltip names the day and no time', () => {
    const noon = Date.UTC(2026, 11, 16, 12) / 1000;
    const day = new Date(noon * 1000).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
    expect(stamp(noon, true, true)).toBe(day);
    expect(stamp(noon, true)).toMatch(/\d:\d\d/);
    expect(stamp(noon, true, true)).not.toContain(':');
});
