/**
 * PHP backed enums as const objects.
 *
 *   export const Plan = backedEnum('App\\Enums\\Plan', { Essential: 'starter', Pro: 'pro' }, { label(p: Plan) { ... } });
 *   export type Plan = EnumValue<typeof Plan>;     // 'starter' | 'pro'
 *
 *   Plan.Pro                 // 'pro' (PHP Plan::Pro)
 *   Plan.cases()             // ['starter', 'pro']
 *   Plan.from('pro')         // 'pro'; throws ValueError like PHP for an unknown value
 *   Plan.tryFrom('nope')     // null
 *   Plan.label(Plan.Pro)     // enum methods take the case as their first argument
 *
 * A case is its backing value: models with `enumCast(Plan)` read and write the
 * raw value ('pro'), so `$workspace->plan === Plan::Pro` becomes
 * `workspace.plan === Plan.Pro` and `$plan->label()` becomes `Plan.label(plan)`.
 * `$plan->value` is the case itself.
 */
export class ValueError extends Error {}

export interface BackedEnumStatics<V extends string | number> {
    readonly phpClass: string;
    /** PHP `Enum::cases()`: the backing values in declaration order. */
    cases(): V[];
    /** PHP `Enum::from()`. */
    from(value: unknown): V;
    /** PHP `Enum::tryFrom()`. */
    tryFrom(value: unknown): V | null;
    /** The case name for a value (`$case->name`). */
    nameOf(value: V): string;
}

export type EnumValue<E> = E extends BackedEnumStatics<infer V> ? V : never;

export function backedEnum<const C extends Record<string, string | number>, M extends object = object>(
    phpClass: string,
    cases: C,
    methods?: M,
): Readonly<C> & BackedEnumStatics<C[keyof C]> & M {
    type V = C[keyof C];
    const values = Object.values(cases) as V[];
    const statics: BackedEnumStatics<V> = {
        phpClass,
        cases: () => [...values],
        from(value: unknown): V {
            const hit = statics.tryFrom(value);
            if (hit === null) {
                const shown = typeof value === 'string' ? `"${value}"` : String(value);
                throw new ValueError(`${shown} is not a valid backing value for enum ${phpClass}`);
            }
            return hit;
        },
        tryFrom(value: unknown): V | null {
            return values.includes(value as V) ? (value as V) : null;
        },
        nameOf(value: V): string {
            const name = Object.keys(cases).find((k) => cases[k] === value);
            if (name === undefined) throw new ValueError(`${String(value)} is not a case of ${phpClass}`);
            return name;
        },
    };
    return Object.freeze(Object.assign({}, cases, statics, methods ?? {})) as Readonly<C> & BackedEnumStatics<V> & M;
}
