import { expect, test } from 'vitest';
import { staleBackup, updatedAgo } from '@/ui/components/machines/machineFormat';

test('a backup becomes stale on the first tick past 48 hours and missing backups are stale even on the server', () => {
    const at = '2026-01-01T10:00:00Z';
    const cutoff = Date.parse('2026-01-03T10:00:00Z');
    expect(staleBackup(null, null)).toBe(true);
    expect(staleBackup(undefined, cutoff)).toBe(true);
    expect(staleBackup(at, null)).toBe(false);
    expect(staleBackup(at, cutoff)).toBe(false);
    expect(staleBackup(at, cutoff + 1)).toBe(true);
});

test('a clock correction resets backup status and the elapsed label never goes negative', () => {
    const backup = '2026-01-01T10:00:00Z';
    const initial = Date.parse('2026-01-03T10:30:00Z');
    const corrected = initial - 3600000;
    expect(staleBackup(backup, initial)).toBe(true);
    expect(staleBackup(backup, corrected)).toBe(false);
    expect(updatedAgo(initial, corrected)).toBe('0s');
    expect(updatedAgo(corrected, corrected + 59_000)).toBe('59s');
    expect(updatedAgo(corrected, corrected + 60_000)).toBe('1m');
});
