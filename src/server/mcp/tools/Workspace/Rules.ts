/** App\Mcp\Tools\Workspace\Rules: validation helpers the workspace tools share. */

export const Rules = {
    /** A closure rule: an id or a name. */
    reference(attribute: string, value: unknown, fail: (message: string) => void): void {
        if (typeof value !== 'string' && !(typeof value === 'number' && Number.isInteger(value))) {
            fail(`The ${attribute} must be an id or a name.`);
        }
    },

    /** The arguments that were given: no nulls, no blank strings. */
    given(args: Record<string, unknown>): Record<string, unknown> {
        return Object.fromEntries(Object.entries(args).filter(([, value]) => value !== null && value !== undefined && !(typeof value === 'string' && value.trim() === '')));
    },
};
