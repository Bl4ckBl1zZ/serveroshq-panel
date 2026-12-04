/**
 * Rule objects and closures: Laravel's ValidationRule / Rule contracts and the
 * wrappers the validator puts around them (ClosureValidationRule,
 * InvokableValidationRule), with `$fail(...)->translate()` support.
 *
 *   // ValidationRule (app/Rules/*): validate(attribute, value, fail)
 *   class PersonName implements ValidationRule { validate(a, v, fail) { if (...) fail(__('Enter a name...')); } }
 *   // Closure: (attribute, value, fail, validator) => void
 *   ['required', (attribute, value, fail) => { if (value === 'x') fail('The :attribute is bad.'); }]
 *   // Translated on fail, like PHP's PotentiallyTranslatedString:
 *   fail('validation.unique').translate();
 */
import { get as translate, type Replace } from '@/server/laravel/translator';

/** The string `$fail()` returns: kept as given unless translate() is called. */
export class PotentiallyTranslatedString {
    protected translation: string | null = null;

    constructor(protected readonly text: string) {}

    translate(replace: Replace = {}, locale?: string | null): this {
        this.translation = translate(this.text, replace, locale) as string;
        return this;
    }

    original(): string {
        return this.text;
    }

    toString(): string {
        return this.translation ?? this.text;
    }
}

/** `$fail('message')` or `$fail('attribute.key', 'message')`. */
export type FailFn = (attributeOrMessage: string, message?: string) => PotentiallyTranslatedString;

/** A message list from a failed rule: `[key, message]`, key null meaning the attribute itself. */
export type RuleMessages = [string | null, string][];

/** Illuminate\Contracts\Validation\ValidationRule. */
export interface ValidationRule {
    validate(attribute: string, value: unknown, fail: FailFn): void | Promise<void>;
    /** ImplicitRule: also runs when the value is empty or missing. */
    readonly implicit?: boolean;
    /** The PHP class name, used for custom message keys (`attribute.rule_name`). */
    readonly ruleClass?: string;
    setData?(data: Record<string, unknown>): unknown;
    setValidator?(validator: unknown): unknown;
}

/** Illuminate\Contracts\Validation\Rule (passes/message). */
export interface RuleContract {
    passes(attribute: string, value: unknown): boolean | Promise<boolean>;
    message(): string | string[] | Record<string, string> | RuleMessages | null | undefined;
    readonly implicit?: boolean;
    readonly ruleClass?: string;
    setData?(data: Record<string, unknown>): unknown;
    setValidator?(validator: unknown): unknown;
}

/** A closure rule: `(attribute, value, fail, validator) => void`. */
export type ClosureRule = (attribute: string, value: unknown, fail: FailFn, validator: unknown) => void | Promise<void>;

export function isRuleContract(value: unknown): value is RuleContract {
    return typeof value === 'object' && value !== null && typeof (value as RuleContract).passes === 'function' && 'message' in value;
}

export function isValidationRule(value: unknown): value is ValidationRule {
    return typeof value === 'object' && value !== null && typeof (value as ValidationRule).validate === 'function' && !isRuleContract(value);
}

/** The class name a rule reports (get_class()). */
export function ruleClassOf(rule: object): string {
    const declared = (rule as { ruleClass?: unknown }).ruleClass;
    if (typeof declared === 'string') return declared;
    return rule.constructor?.name && rule.constructor !== Object ? rule.constructor.name : 'Closure';
}

abstract class FailCollector {
    protected failed = false;
    protected collected: [string | null, PotentiallyTranslatedString][] = [];

    protected failFn(): FailFn {
        return (attributeOrMessage: string, message?: string) => {
            this.failed = true;
            const pending = new PotentiallyTranslatedString(message ?? attributeOrMessage);
            if (message === undefined) {
                this.collected.push([null, pending]);
            } else {
                const existing = this.collected.findIndex(([k]) => k === attributeOrMessage);
                if (existing !== -1) this.collected[existing] = [attributeOrMessage, pending];
                else this.collected.push([attributeOrMessage, pending]);
            }
            return pending;
        };
    }

    message(): RuleMessages {
        return this.collected.map(([k, m]) => [k, m.toString()]);
    }
}

/** Illuminate\Validation\ClosureValidationRule. */
export class ClosureValidationRule extends FailCollector implements RuleContract {
    readonly ruleClass = 'Illuminate\\Validation\\ClosureValidationRule';
    protected validator: unknown = null;

    constructor(readonly callback: ClosureRule) {
        super();
    }

    async passes(attribute: string, value: unknown): Promise<boolean> {
        this.failed = false;
        this.collected = [];
        await this.callback(attribute, value, this.failFn(), this.validator);
        return !this.failed;
    }

    setValidator(validator: unknown): this {
        this.validator = validator;
        return this;
    }
}

/** Illuminate\Validation\InvokableValidationRule. */
export class InvokableValidationRule extends FailCollector implements RuleContract {
    readonly implicit: boolean;
    readonly ruleClass: string;
    protected validator: { getData(): Record<string, unknown> } | null = null;

    constructor(readonly invokable: ValidationRule) {
        super();
        this.implicit = invokable.implicit === true;
        this.ruleClass = ruleClassOf(invokable);
    }

    async passes(attribute: string, value: unknown): Promise<boolean> {
        this.failed = false;
        this.collected = [];
        if (this.invokable.setData && this.validator) this.invokable.setData(this.validator.getData());
        if (this.invokable.setValidator) this.invokable.setValidator(this.validator);
        await this.invokable.validate(attribute, value, this.failFn());
        return !this.failed;
    }

    setValidator(validator: { getData(): Record<string, unknown> }): this {
        this.validator = validator;
        return this;
    }
}

/** Normalises any rule's message() result to `[key, message]` pairs. */
export function normaliseMessages(messages: RuleContract['message'] extends () => infer R ? R : never): RuleMessages {
    if (messages === null || messages === undefined || messages === '') return [];
    if (typeof messages === 'string') return [[null, messages]];
    if (Array.isArray(messages)) {
        return messages.map((m) => (Array.isArray(m) ? [m[0], m[1]] : [null, m])) as RuleMessages;
    }
    return Object.entries(messages).map(([k, v]) => [/^\d+$/.test(k) ? null : k, v]);
}
