/**
 * Illuminate\Validation\Rules\Password.
 *
 *   ['required', 'string', 'max:128', Password.default(), 'confirmed']
 *   Password.min(12).mixedCase().letters().numbers().symbols().uncompromised()
 *
 * The app's default (AppServiceProvider::configureDefaults) is installed here:
 * in production `min(12)->mixedCase()->letters()->numbers()->symbols()->uncompromised()`,
 * otherwise `min(8)`. `uncompromised()` asks api.pwnedpasswords.com (k-anonymity,
 * like NotPwnedVerifier); tests swap the checker with `Password.verifyUncompromisedUsing()`.
 */
import { createHash } from 'node:crypto';
import { blank, arrHas, isArray } from './support';
import { Validator, isProduction } from './Validator';

/** UncompromisedVerifier::verify: true when the password is NOT in a breach above the threshold. */
export type UncompromisedVerifier = (value: string, threshold: number) => Promise<boolean>;

/** NotPwnedVerifier over fetch (30 s timeout; a failed request counts as not compromised). */
export const notPwnedVerifier: UncompromisedVerifier = async (value, threshold) => {
    if (value === '' || value === '0') return false;
    const hash = createHash('sha1').update(value).digest('hex').toUpperCase();
    const prefix = hash.slice(0, 5);
    let body = '';
    try {
        const res = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
            headers: { 'Add-Padding': 'true' },
            signal: AbortSignal.timeout(30_000),
        });
        if (res.ok) body = await res.text();
    } catch {
        body = '';
    }
    const lines = body.trim().split('\n').filter((line) => line.includes(':'));
    return !lines.some((line) => {
        const [suffix, count] = line.split(':');
        return prefix + suffix.trim() === hash && Number(count) > threshold;
    });
};

let verifier: UncompromisedVerifier = notPwnedVerifier;

type DefaultCallback = (() => Password | null) | Password | null;

const appDefaults: DefaultCallback = () => (isProduction() ? Password.min(12).mixedCase().letters().numbers().symbols().uncompromised() : null);

let defaultCallback: DefaultCallback = appDefaults;

export class Password {
    readonly ruleClass = 'Illuminate\\Validation\\Rules\\Password';
    /** ImplicitRule: runs even when the value is empty or missing. */
    readonly implicit = true;

    protected minLength: number;
    protected maxLength: number | null = null;
    protected isRequired = false;
    protected isSometimes = false;
    protected needsMixedCase = false;
    protected needsLetters = false;
    protected needsNumbers = false;
    protected needsSymbols = false;
    protected needsUncompromised = false;
    protected compromisedThreshold = 0;
    protected customRules: unknown[] = [];
    protected messages: string[] = [];
    protected validator: Validator | null = null;
    protected data: Record<string, unknown> | null = null;

    constructor(min: number) {
        this.minLength = Math.max(Math.trunc(min), 1);
    }

    /** Password::defaults($callback) sets the default; Password::defaults() returns it. */
    static defaults(callback?: DefaultCallback): Password | void {
        if (callback === undefined) return Password.default();
        defaultCallback = callback;
    }

    static default(): Password {
        const password = typeof defaultCallback === 'function' ? defaultCallback() : defaultCallback;
        return password instanceof Password ? password.clone() : Password.min(8);
    }

    /** Restores the app's default (tests). */
    static resetDefaults(): void {
        defaultCallback = appDefaults;
        verifier = notPwnedVerifier;
    }

    /** Swap the breach checker (tests, or another source). */
    static verifyUncompromisedUsing(next: UncompromisedVerifier): void {
        verifier = next;
    }

    static required(): Password {
        const password = Password.default();
        password.isRequired = true;
        return password;
    }

    static sometimes(): Password {
        const password = Password.default();
        password.isSometimes = true;
        return password;
    }

    static min(size: number): Password {
        return new Password(size);
    }

    protected clone(): Password {
        const copy = Object.create(Password.prototype) as Password;
        Object.assign(copy, this);
        copy.customRules = [...this.customRules];
        copy.messages = [];
        return copy;
    }

    max(size: number): this {
        this.maxLength = size;
        return this;
    }

    uncompromised(threshold = 0): this {
        this.needsUncompromised = true;
        this.compromisedThreshold = threshold;
        return this;
    }

    mixedCase(): this {
        this.needsMixedCase = true;
        return this;
    }

    letters(): this {
        this.needsLetters = true;
        return this;
    }

    numbers(): this {
        this.needsNumbers = true;
        return this;
    }

    symbols(): this {
        this.needsSymbols = true;
        return this;
    }

    rules(rules: unknown): this {
        this.customRules = Array.isArray(rules) ? rules : [rules];
        return this;
    }

    setValidator(validator: Validator): this {
        this.validator = validator;
        return this;
    }

    setData(data: Record<string, unknown>): this {
        this.data = data;
        return this;
    }

    /** The rules the iterator yields ([...$this]). */
    toRules(): unknown[] {
        return [
            ...(this.isRequired ? ['required'] : []),
            ...(this.isSometimes ? ['sometimes'] : []),
            'string',
            `min:${this.minLength}`,
            ...(this.maxLength ? [`max:${this.maxLength}`] : []),
            ...this.customRules,
        ];
    }

    async passes(attribute: string, value: unknown): Promise<boolean> {
        this.messages = [];
        if (!this.isRequired && !this.isSometimes && !arrHas(this.data ?? {}, attribute)) return true;
        if (blank(value) && !this.isRequired && this.validator?.hasRule(attribute, ['Nullable'])) return true;
        const outer = this.validator!;
        // The data already carries the outer validator's placeholders, so it parses to itself.
        const inner = Validator.make(this.data ?? {}, { [attribute]: this.toRules() as never }, outer.customMessages, outer.customAttributes);
        inner.after((v) => {
            if (typeof value !== 'string') return;
            if (this.needsMixedCase && !/(\p{Ll}+.*\p{Lu})|(\p{Lu}+.*\p{Ll})/u.test(value)) v.addFailure(attribute, 'password.mixed');
            if (this.needsLetters && !/\p{L}/u.test(value)) v.addFailure(attribute, 'password.letters');
            if (this.needsSymbols && !/\p{Z}|\p{S}|\p{P}/u.test(value)) v.addFailure(attribute, 'password.symbols');
            if (this.needsNumbers && !/\p{N}/u.test(value)) v.addFailure(attribute, 'password.numbers');
        });
        if (await inner.fails()) return this.fail(inner.errors().all());
        if (this.needsUncompromised && !(await verifier(isArray(value) ? '' : String(value ?? ''), this.compromisedThreshold))) {
            inner.addFailure(attribute, 'password.uncompromised');
            return this.fail(inner.errors().all());
        }
        return true;
    }

    message(): string[] {
        return this.messages;
    }

    protected fail(messages: string[]): false {
        this.messages = [...this.messages, ...messages];
        return false;
    }

    appliedRules(): Record<string, unknown> {
        return {
            min: this.minLength,
            max: this.maxLength,
            mixedCase: this.needsMixedCase,
            letters: this.needsLetters,
            numbers: this.needsNumbers,
            symbols: this.needsSymbols,
            uncompromised: this.needsUncompromised,
            compromisedThreshold: this.compromisedThreshold,
            customRules: this.customRules,
        };
    }

    /** For the HTML `passwordrules` attribute. */
    toPasswordRulesString(): string {
        const rules = [`minlength: ${this.minLength}`];
        if (this.maxLength) rules.push(`maxlength: ${this.maxLength}`);
        if (this.needsMixedCase) {
            rules.push('required: lower');
            rules.push('required: upper');
        } else if (this.needsLetters) {
            rules.push('required: lower');
        }
        if (this.needsNumbers) rules.push('required: digit');
        if (this.needsSymbols) rules.push('required: special');
        return `${rules.join('; ')};`;
    }
}
