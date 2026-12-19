import { afterEach, expect, test, vi } from 'vitest';
import { savedAppearance, savedAppearanceSync } from '@/ui/lib/savedAppearance';

const page = (id: number, appearance: string | null, appearance_version: number) => ({ auth: { user: { id, appearance, appearance_version } } });

afterEach(() => { vi.unstubAllGlobals(); });

test('a stale page cannot undo another tab’s save, while a fresh page can reset the version', () => {
    const storage = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) });
    const apply = vi.fn();
    const sync = savedAppearanceSync(apply);
    sync(page(1, 'light', 1));
    savedAppearanceSync(vi.fn())(page(1, 'system', 2));
    sync(page(1, 'light', 1));
    expect(apply).toHaveBeenLastCalledWith('system');
    sync(page(1, 'dark', 1), true);
    expect(apply).toHaveBeenLastCalledWith('dark');
    sync(page(2, 'light', 1));
    expect(apply).toHaveBeenLastCalledWith('light');
    sync(page(1, null, 0));
    expect(apply).toHaveBeenLastCalledWith('dark');
});

test('blocked storage keeps the newest save in memory and View as never copies the mode', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); } });
    const apply = vi.fn();
    const sync = savedAppearanceSync(apply);
    sync(page(1, 'dark', 2));
    sync({ ...page(1, 'light', 3), viewingAs: { name: 'Sam' } });
    expect(apply).toHaveBeenCalledTimes(1);
    sync(page(1, 'system', 1));
    expect(apply).toHaveBeenLastCalledWith('dark');
    expect(savedAppearance(page(1, 'purple', 2))).toBeNull();
    expect(savedAppearance({})).toBeNull();
});
