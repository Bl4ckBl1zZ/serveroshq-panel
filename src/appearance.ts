export const appearanceModes = ['system', 'light', 'dark'] as const;
export type Appearance = (typeof appearanceModes)[number];

export function validAppearance(value: unknown): Appearance | null {
    return appearanceModes.find((mode) => mode === value) ?? null;
}

/** A workspace theme can be made for one mode only. */
export function forcedAppearance(css: string | null): 'dark' | 'light' | null {
    const match = css?.match(/--theme-appearance\s*:\s*(dark|light)\b/i);
    return match ? (match[1].toLowerCase() as 'dark' | 'light') : null;
}
