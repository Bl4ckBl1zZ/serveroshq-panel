/**
 * Decodes the rule specs and file stubs used in tests/fixtures/validation/*.json
 * (written by port/scripts/fixtures/validation/validator.php) into real rules and uploads.
 */
import { MachineEnvironment } from '@/server/enums';
import { Password, Rule, type FailFn, type RuleItem, type Rules } from '@/server/laravel/validation';
import { NotDisposableEmail } from '@/server/rules/NotDisposableEmail';
import { PersonName } from '@/server/rules/PersonName';
import { UniqueEmail } from '@/server/rules/UniqueEmail';

type Spec = Record<string, unknown> & { $rule: string };

function buildRule(spec: unknown): RuleItem {
    if (typeof spec !== 'object' || spec === null || !('$rule' in spec)) return spec as RuleItem;
    const s = spec as Spec;
    switch (s.$rule) {
        case 'in':
            return Rule.in(s.values as string[]);
        case 'notIn':
            return Rule.notIn(s.values as string[]);
        case 'unique':
        case 'exists': {
            const rule = s.$rule === 'unique' ? Rule.unique(s.table as string, (s.column as string) ?? 'NULL') : Rule.exists(s.table as string, (s.column as string) ?? 'NULL');
            for (const [c, v] of (s.where as [string, unknown][]) ?? []) rule.where(c, v);
            for (const [c, v] of (s.whereNot as [string, unknown][]) ?? []) rule.whereNot(c, v);
            for (const c of (s.whereNull as string[]) ?? []) rule.whereNull(c);
            for (const c of (s.whereNotNull as string[]) ?? []) rule.whereNotNull(c);
            if ('ignore' in s && 'ignore' in rule) (rule as ReturnType<typeof Rule.unique>).ignore(s.ignore, (s.idColumn as string) ?? null);
            return rule;
        }
        case 'enum': {
            const rule = Rule.enum(MachineEnvironment);
            if (s.only) rule.only(s.only as string[]);
            if (s.except) rule.except(s.except as string[]);
            return rule;
        }
        case 'requiredIf':
            return Rule.requiredIf(s.value as boolean);
        case 'dimensions':
            return Rule.dimensions(s.constraints as Record<string, number>);
        case 'array':
            return Rule.array(s.keys as string[]);
        case 'passwordDefault':
            return Password.default();
        case 'password': {
            const p = Password.min(s.min as number);
            if (s.mixedCase) p.mixedCase();
            if (s.letters) p.letters();
            if (s.numbers) p.numbers();
            if (s.symbols) p.symbols();
            if (s.uncompromised) p.uncompromised();
            if (s.max) p.max(s.max as number);
            return p;
        }
        case 'closure':
            return (_attribute: string, value: unknown, fail: FailFn) => {
                if (value === 'bad') fail(s.fail as string);
            };
        case 'closureKeyed':
            return (_attribute: string, _value: unknown, fail: FailFn) => {
                fail(s.key as string, s.fail as string);
            };
        case 'closureTranslate':
            return (_attribute: string, _value: unknown, fail: FailFn) => {
                fail(s.fail as string).translate();
            };
        case 'personName':
            return new PersonName();
        case 'uniqueEmail':
            return new UniqueEmail((s.ignore as number) ?? null);
        case 'notDisposableEmail':
            return new NotDisposableEmail();
    }
    throw new Error(`Unknown rule spec ${s.$rule}`);
}

export function buildRules(rules: Record<string, unknown>): Rules {
    const out: Rules = {};
    for (const [attribute, set] of Object.entries(rules)) {
        out[attribute] = Array.isArray(set) ? set.map(buildRule) : buildRule(set);
    }
    return out;
}

/** Turns {"$file": {name, type, base64}} stubs into File-like uploads. */
export function buildData(data: unknown): unknown {
    if (Array.isArray(data)) return data.map(buildData);
    if (data !== null && typeof data === 'object') {
        const obj = data as Record<string, unknown>;
        if ('$file' in obj) {
            const f = obj.$file as { name: string; type: string; base64: string };
            const bytes = Buffer.from(f.base64, 'base64');
            return {
                name: f.name,
                type: f.type,
                size: bytes.length,
                arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
                text: async () => bytes.toString('utf8'),
                extension: () => (f.name.includes('.') ? f.name.split('.').pop()!.toLowerCase() : ''),
            };
        }
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(obj)) out[k] = buildData(v);
        return out;
    }
    return data;
}
