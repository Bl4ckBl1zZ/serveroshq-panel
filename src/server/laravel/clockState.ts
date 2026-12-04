/** Shared clock state (kept separate so carbon.ts and clock.ts don't import each other). */
export const clockState: { frozenMs: number | null } = { frozenMs: null };

export function nowMs(): number {
    return clockState.frozenMs ?? Date.now();
}
