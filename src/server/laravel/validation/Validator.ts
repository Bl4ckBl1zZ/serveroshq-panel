/**
 * Illuminate\Validation\Validator, with Laravel's exact message keys and text.
 *
 *   const v = Validator.make(data, { name: 'required|string|max:255', 'items.*.id': ['integer', Rule.exists('items', 'id')] });
 *   if (await v.fails()) return back().withErrors(v.errors());
 *   const clean = await v.validated();
 *
 *   await validate(req, { email: ['required', 'email'] });   // throws ValidationException (422 / redirect back)
 *
 * Validation is async (unique/exists query the database, file rules read the
 * upload's bytes, rule objects and closures may await). `errors()` is available
 * once `passes()`/`fails()`/`validate()` has run.
 *
 * Rules are strings ('required|max:255'), arrays mixing strings, Rule.* objects,
 * closures `(attribute, value, fail) => ...` and rule objects with
 * `validate(attribute, value, fail)` (ValidationRule) or `passes()/message()` (Rule).
 * Messages come from the translator (`validation.*` for the current locale),
 * custom messages (`'name.required'`, `'*.max'`, `'items.*.id.integer'`) and
 * custom attribute names, with Laravel's lookup order and placeholders.
 */
import { hasConfig, config } from '@/server/laravel/config';
import { get as translate, getLocale } from '@/server/laravel/translator';
import { ValidationException } from './ValidationException';
import { MessageBag } from './MessageBag';
import { Exists, Unique, isStringableRule } from './Rules';
import {
    ClosureValidationRule,
    InvokableValidationRule,
    isRuleContract,
    isValidationRule,
    normaliseMessages,
    ruleClassOf,
    type ClosureRule,
    type RuleContract,
    type ValidationRule,
} from './CustomRules';
import { inspectFile, type FileInfo } from './files';
import { initializeAndGatherData, validators } from './validators';
import { replacers } from './replacers';
import {
    arrDot,
    arrForget,
    arrGet,
    arrHas,
    cloneData,
    dataGet,
    arrSet,
    entries,
    isArray,
    isFile,
    phpString,
    phpTrim,
    pregQuote,
    snake,
    strGetcsv,
    strIreplace,
    strIs,
    strReplace,
    studly,
    toPhpShape,
    ucfirst,
    upper,
    type Bag,
} from './support';

/** One rule as given: a string, a Rule.* object, a closure, or a rule object. */
export type RuleItem = string | object | ClosureRule;
/** What a rules map holds per attribute. */
export type RuleSet = string | RuleItem | RuleItem[];
export type Rules = Record<string, RuleSet>;
export type Messages = Record<string, string | Record<string, string>>;
export type Attributes = Record<string, string>;

/** Internal: a rule after explosion. Strings, array-form rules (`['max', 5]`), retained Unique/Exists objects, or RuleContract wrappers. */
type Item = string | unknown[] | Unique | Exists | RuleContract;

const HASH = 'nWq8vRz3Kp';
const DOT = `__dot__${HASH}`;
const ASTERISK = `__asterisk__${HASH}`;

const IMPLICIT_RULES = [
    'Accepted', 'AcceptedIf', 'Declined', 'DeclinedIf', 'Filled', 'Missing', 'MissingIf', 'MissingUnless', 'MissingWith',
    'MissingWithAll', 'Present', 'PresentIf', 'PresentUnless', 'PresentWith', 'PresentWithAll', 'Required', 'RequiredIf',
    'RequiredIfAccepted', 'RequiredIfDeclined', 'RequiredUnless', 'RequiredWith', 'RequiredWithAll', 'RequiredWithout', 'RequiredWithoutAll',
];

const DEPENDENT_RULES = [
    'After', 'AfterOrEqual', 'Before', 'BeforeOrEqual', 'Confirmed', 'Different', 'ExcludeIf', 'ExcludeUnless', 'ExcludeWith',
    'ExcludeWithout', 'Gt', 'Gte', 'Lt', 'Lte', 'AcceptedIf', 'DeclinedIf', 'RequiredIf', 'RequiredIfAccepted', 'RequiredIfDeclined',
    'RequiredUnless', 'RequiredWith', 'RequiredWithAll', 'RequiredWithout', 'RequiredWithoutAll', 'PresentIf', 'PresentUnless',
    'PresentWith', 'PresentWithAll', 'Prohibited', 'ProhibitedIf', 'ProhibitedIfAccepted', 'ProhibitedIfDeclined', 'ProhibitedUnless',
    'Prohibits', 'MissingIf', 'MissingUnless', 'MissingWith', 'MissingWithAll', 'Same', 'Unique',
];

const EXCLUDE_RULES = ['Exclude', 'ExcludeIf', 'ExcludeUnless', 'ExcludeWith', 'ExcludeWithout'];
const SIZE_RULES = ['Size', 'Between', 'Min', 'Max', 'Gt', 'Lt', 'Gte', 'Lte'];
const DEFAULT_NUMERIC_RULES = ['Numeric', 'Integer', 'Decimal'];

/** Resolves the signed-in user's password hash for `current_password` (null = guest). */
export type CurrentPasswordResolver = (guard: string | null) => string | null | Promise<string | null>;

let currentPasswordResolver: CurrentPasswordResolver = () => null;

/** Hook for `current_password`: the auth layer installs how to read the current user's hash. */
export function resolveCurrentPasswordUsing(resolver: CurrentPasswordResolver): void {
    currentPasswordResolver = resolver;
}

function encodeAttributeWithPlaceholder(attribute: string): string {
    return attribute.split('\\.').join(DOT);
}

function replacePlaceholderInString(value: string): string {
    return value.split(DOT).join('.').split(ASTERISK).join('*');
}

function parseData(data: unknown): unknown {
    if (Array.isArray(data)) return data.map((v) => (isArray(v) ? parseData(v) : v));
    if (!isArray(data)) return data;
    const out: Bag = {};
    for (const [key, value] of Object.entries(data)) {
        out[key.split('.').join(DOT).split('*').join(ASTERISK)] = isArray(value) ? parseData(value) : value;
    }
    return out;
}

function replacePlaceholders(data: unknown): unknown {
    if (Array.isArray(data)) return data.map((v) => (isArray(v) ? replacePlaceholders(v) : v));
    if (!isArray(data)) return data;
    const out: Bag = {};
    for (const [key, value] of Object.entries(data)) out[replacePlaceholderInString(key)] = isArray(value) ? replacePlaceholders(value) : value;
    return out;
}

/** Bounded: rule strings can carry ids (`unique:...,5`), so the oldest entries are dropped. */
const parseCache = new Map<string, [string, string[]]>();
export const PARSE_CACHE_LIMIT = 1000;
/** The number of cached rule strings (tests). */
export const parseCacheSize = (): number => parseCache.size;

/** ValidationRuleParser::parse for strings. */
function parseStringRule(rule: string): [string, string[]] {
    const cached = parseCache.get(rule);
    if (cached) return cached;
    let name = rule;
    let parameters: string[] = [];
    const colon = rule.indexOf(':');
    if (colon !== -1) {
        name = rule.slice(0, colon);
        const parameter = rule.slice(colon + 1);
        parameters = ['regex', 'not_regex', 'notregex'].includes(name.toLowerCase()) ? [parameter] : strGetcsv(parameter);
    }
    const result: [string, string[]] = [normaliseRule(studly(phpTrim(name))), parameters];
    if (parseCache.size >= PARSE_CACHE_LIMIT) parseCache.delete(parseCache.keys().next().value!);
    parseCache.set(rule, result);
    return result;
}

/** ValidationRuleParser::normalizeRule. */
function normaliseRule(rule: string): string {
    if (rule === 'Int') return 'Integer';
    if (rule === 'Bool') return 'Boolean';
    return rule;
}

/** ValidationRuleParser::parseArrayRule: `['max', 5]` is max with the parameter 5. */
function parseArrayRule(rule: unknown[]): [string, string[]] {
    return [normaliseRule(studly(phpTrim(phpString(rule[0] ?? '')))), rule.slice(1).map((parameter) => phpString(parameter))];
}

/** ValidationRuleParser::parse. */
export function parseRule(rule: Item): [string | RuleContract, string[]] {
    if (rule instanceof Unique || rule instanceof Exists) return parseStringRule(rule.toRuleString());
    if (Array.isArray(rule)) return parseArrayRule(rule);
    if (typeof rule === 'object') return [rule, []];
    return parseStringRule(rule);
}

/** ValidationRuleParser::prepareRule. */
function prepareRule(rule: unknown): Item | null {
    if (typeof rule === 'function') return new ClosureValidationRule(rule as ClosureRule);
    if (isValidationRule(rule)) return new InvokableValidationRule(rule as ValidationRule);
    if (isRuleContract(rule)) return rule;
    if ((rule instanceof Unique || rule instanceof Exists) && rule.hasQueryConditions()) return rule;
    if (isStringableRule(rule)) return rule.toRuleString();
    if (typeof rule === 'string' || Array.isArray(rule)) return rule;
    return phpString(rule);
}

/** ValidationRuleParser::explodeExplicitRule. */
function explodeExplicitRule(rule: unknown): Item[] {
    if (typeof rule === 'string') return rule.split('|');
    if (!Array.isArray(rule)) {
        if (isStringableRule(rule) && rule.explodes) return rule.toRuleString().split('|');
        const prepared = prepareRule(rule);
        return prepared === null ? [] : [prepared];
    }
    const out: Item[] = [];
    for (const value of rule) {
        if (isStringableRule(value) && value.explodes) out.push(...value.toRuleString().split('|'));
        else {
            const prepared = prepareRule(value);
            if (prepared !== null) out.push(prepared);
        }
    }
    return out;
}

/** Falsy as PHP's array_filter sees it (for rule lists). */
function phpFalsy(value: unknown): boolean {
    return value === null || value === undefined || value === false || value === '' || value === '0' || value === 0 || (Array.isArray(value) && value.length === 0);
}

/** ValidationRuleParser::filterConditionalRules (without Rule::when support). */
function filterConditionalRules(rules: Map<string, unknown>): Map<string, unknown> {
    const out = new Map<string, unknown>();
    for (const [attribute, attributeRules] of rules) {
        if (!Array.isArray(attributeRules)) {
            out.set(attribute, attributeRules);
            continue;
        }
        out.set(
            attribute,
            attributeRules.filter((r) => !phpFalsy(r)),
        );
    }
    return out;
}

class ValidationRuleParser {
    implicitAttributes = new Map<string, string[]>();

    constructor(readonly data: Bag) {}

    explode(rules: Map<string, unknown>): { rules: Map<string, Item[]>; implicitAttributes: Map<string, string[]> } {
        this.implicitAttributes = new Map();
        const exploded = this.explodeRules(rules);
        return { rules: exploded as Map<string, Item[]>, implicitAttributes: this.implicitAttributes };
    }

    protected explodeRules(rules: Map<string, unknown>): Map<string, unknown> {
        const result = new Map(rules);
        for (const [key, rule] of [...rules]) {
            if (key.includes('*')) {
                this.explodeWildcardRules(result, key, [rule]);
                result.delete(key);
            } else {
                result.set(key, explodeExplicitRule(rule));
            }
        }
        return result;
    }

    protected explodeWildcardRules(results: Map<string, unknown>, attribute: string, rules: unknown[]): void {
        const pattern = new RegExp(`^${pregQuote(attribute, '/').split('\\*').join('[^\\.]*')}$`, 'u');
        const data = initializeAndGatherData(attribute, this.data);
        for (const key of data.keys()) {
            if (key.startsWith(attribute) || pattern.test(key)) {
                for (const rule of rules) {
                    const list = this.implicitAttributes.get(attribute) ?? [];
                    list.push(key);
                    this.implicitAttributes.set(attribute, list);
                    const merge = explodeExplicitRule(rule);
                    const existing = results.has(key) ? explodeExplicitRule(results.get(key)) : [];
                    results.set(key, [...existing, ...merge]);
                }
            }
        }
    }
}

/** ValidatedInput, as `safe()` returns it. */
export class ValidatedInput {
    constructor(private readonly input: Bag) {}

    all(): Bag {
        return this.input;
    }

    only(keys: string[]): Bag {
        const out: Bag = {};
        for (const key of keys) {
            const missing = Symbol('missing');
            const value = arrGet(this.input, key, missing);
            if (value !== missing) arrSet(out, key, value);
        }
        return out;
    }

    except(keys: string[]): Bag {
        const out = cloneData(this.input);
        for (const key of keys) arrForget(out, key);
        return out;
    }

    has(key: string): boolean {
        return arrHas(this.input, key);
    }

    input_(key: string, fallback: unknown = null): unknown {
        return arrGet(this.input, key, fallback);
    }

    toJSON(): Bag {
        return this.input;
    }
}

export class Validator {
    /** Custom messages, `{ 'name.required': '...' }`. */
    customMessages: Messages;
    /** Custom attribute names. */
    customAttributes: Attributes;
    /** Custom displayed values, `{ attribute: { value: 'shown' } }`. */
    customValues: Record<string, Record<string, string>> = {};
    fallbackMessages: Messages = {};
    /** Factory default: drop array keys that have no rule of their own from validated(). */
    excludeUnvalidatedArrayKeys = true;

    /** @internal The data, with dots and asterisks in keys replaced by placeholders. */
    data: Bag;
    /** @internal */
    rules = new Map<string, Item[]>();
    /** @internal Wildcard attribute => the concrete attributes it expanded to. */
    implicitAttributes = new Map<string, string[]>();
    /** @internal */
    numericRules: string[] = [...DEFAULT_NUMERIC_RULES];
    /** @internal */
    currentRule: unknown = null;
    /** @internal */
    distinctValues = new Map<string, Map<string, unknown>>();

    protected initialRules: Map<string, unknown>;
    protected bag: MessageBag | null = null;
    protected failedRules = new Map<string, Map<string, string[]>>();
    protected excludeAttributes = new Set<string>();
    protected afterCallbacks: ((validator: Validator) => unknown)[] = [];
    protected stopOnFirstFailureFlag = false;
    protected implicitAttributesFormatter: ((attribute: string) => string) | null = null;
    protected files = new WeakMap<object, FileInfo>();
    protected primaryCache: Map<string, string> | null = null;

    constructor(data: Bag, rules: Rules, messages: Messages = {}, attributes: Attributes = {}) {
        this.customMessages = messages;
        this.data = parseData(cloneData(data)) as Bag;
        this.customAttributes = attributes;
        this.initialRules = new Map();
        this.setRules(rules);
    }

    /** Validator::make (the Factory: unvalidated array keys are excluded from validated()). */
    static make(data: Bag, rules: Rules, messages: Messages = {}, attributes: Attributes = {}): Validator {
        return new Validator(data, rules, messages, attributes);
    }

    // --- running -----------------------------------------------------------------

    /** Runs every rule. True when there are no errors. */
    async passes(): Promise<boolean> {
        this.bag = new MessageBag();
        this.distinctValues = new Map();
        this.failedRules = new Map();
        this.excludeAttributes = new Set();
        await this.inspectFiles(this.data);

        for (const [attribute, rules] of [...this.rules]) {
            if (this.shouldBeExcluded(attribute)) {
                this.removeAttribute(attribute);
                continue;
            }
            if (this.stopOnFirstFailureFlag && this.bag.isNotEmpty()) break;
            for (const rule of rules) {
                await this.validateAttribute(attribute, rule);
                if (this.shouldBeExcluded(attribute)) break;
                if (this.shouldStopValidating(attribute)) break;
            }
        }
        for (const attribute of [...this.rules.keys()]) {
            if (this.shouldBeExcluded(attribute)) this.removeAttribute(attribute);
        }
        for (const after of this.afterCallbacks) await after(this);
        return this.bag.isEmpty();
    }

    async fails(): Promise<boolean> {
        return !(await this.passes());
    }

    /** Runs the validator and returns the validated data, or throws ValidationException. */
    async validate(): Promise<Bag> {
        if (await this.fails()) throw this.exception();
        return this.validated();
    }

    /** Validates (if not yet run) and throws with the given error bag name. */
    async validateWithBag(errorBag: string): Promise<Bag> {
        try {
            return await this.validate();
        } catch (e) {
            if (e instanceof ValidationException) e.setErrorBag(errorBag);
            throw e;
        }
    }

    /** The attributes that have rules, with their values. */
    async validated(): Promise<Bag> {
        if (!this.bag) await this.passes();
        if (this.bag!.isNotEmpty()) throw this.exception();
        const results: Bag = {};
        const missing = Symbol('missing');
        const parentKeys = this.excludeUnvalidatedArrayKeys ? this.parentRuleKeys() : new Set<string>();
        for (const [key, rules] of this.rules) {
            const value = dataGet(this.data, key, missing);
            if (this.excludeUnvalidatedArrayKeys && (rules.includes('array') || rules.includes('list')) && value !== null && parentKeys.has(key)) continue;
            if (value !== missing) arrSet(results, key, cloneData(value));
        }
        return toPhpShape(replacePlaceholders(results)) as Bag;
    }

    /** validated() wrapped in a ValidatedInput (`only`, `except`, `all`). */
    async safe(keys?: string[]): Promise<ValidatedInput | Bag> {
        const input = new ValidatedInput(await this.validated());
        return keys ? input.only(keys) : input;
    }

    protected exception(): ValidationException {
        return new ValidationException(this.bag!.toArray());
    }

    protected parentRuleKeys(): Set<string> {
        const parents = new Set<string>();
        for (let key of this.rules.keys()) {
            while (key.includes('.')) {
                key = key.slice(0, key.lastIndexOf('.'));
                parents.add(key);
            }
        }
        return parents;
    }

    /** The errors of the last run. */
    errors(): MessageBag {
        if (!this.bag) throw new Error('Validation has not run yet: await validator.passes() (or fails()/validate()) first.');
        return this.bag;
    }

    messages(): MessageBag {
        return this.errors();
    }

    getMessageBag(): MessageBag {
        return this.errors();
    }

    /** Failed rules per attribute: `{ name: { Required: [] } }`. */
    failed(): Record<string, Record<string, string[]>> {
        const out: Record<string, Record<string, string[]>> = {};
        for (const [attribute, rules] of this.failedRules) out[attribute] = Object.fromEntries(rules);
        return out;
    }

    /** Callbacks run after the rules (`$validator->after(...)`); they may add errors via errors().add(). */
    after(callback: ((validator: Validator) => unknown) | ((validator: Validator) => unknown)[]): this {
        if (Array.isArray(callback)) {
            for (const c of callback) this.after(c);
            return this;
        }
        this.afterCallbacks.push(callback);
        return this;
    }

    stopOnFirstFailure(stop = true): this {
        this.stopOnFirstFailureFlag = stop;
        return this;
    }

    /** `$validator->sometimes($attribute, $rules, fn ($input, $item) => ...)`. */
    sometimes(attribute: string | string[], rules: RuleSet, callback: (input: Bag, item: unknown) => boolean): this {
        const payload = this.data;
        for (const key of Array.isArray(attribute) ? attribute : [attribute]) {
            const response = new ValidationRuleParser(this.data).explode(new Map([[key, rules as unknown]]));
            this.implicitAttributes = new Map([...response.implicitAttributes, ...this.implicitAttributes]);
            this.primaryCache = null;
            for (const [ruleKey, ruleValue] of response.rules) {
                if (callback(payload, this.dataForSometimesIteration(ruleKey, !key.endsWith('.*')))) {
                    this.addRules(new Map([[encodeAttributeWithPlaceholder(ruleKey), ruleValue as unknown]]));
                }
            }
        }
        return this;
    }

    protected dataForSometimesIteration(attribute: string, removeLastSegment: boolean): unknown {
        const lastDot = attribute.lastIndexOf('.');
        const path = lastDot !== -1 && removeLastSegment ? attribute.slice(0, lastDot) : attribute;
        return dataGet(this.data, path);
    }

    // --- rules -------------------------------------------------------------------

    setRules(rules: Rules): this {
        const encoded = new Map<string, unknown>();
        for (const [key, value] of Object.entries(rules)) encoded.set(encodeAttributeWithPlaceholder(key), value);
        this.initialRules = encoded;
        this.rules = new Map();
        this.addRules(encoded);
        return this;
    }

    /** @internal */
    addRules(rules: Map<string, unknown>): void {
        const response = new ValidationRuleParser(this.data).explode(filterConditionalRules(rules));
        for (const [key, rule] of response.rules) this.rules.set(key, [...(this.rules.get(key) ?? []), ...rule]);
        this.implicitAttributes = new Map([...this.implicitAttributes, ...response.implicitAttributes]);
        this.primaryCache = null;
    }

    getRules(): Record<string, Item[]> {
        return Object.fromEntries(this.rules);
    }

    /** Validator::hasRule. */
    hasRule(attribute: string, rules: string | string[]): boolean {
        return this.getRule(attribute, rules) !== null;
    }

    /** Validator::getRule: the first of `rules` on the attribute, with its parameters. */
    getRule(attribute: string, rules: string | string[]): [string, string[]] | null {
        const list = this.rules.get(attribute);
        if (!list) return null;
        const wanted = Array.isArray(rules) ? rules : [rules];
        for (const rule of list) {
            const [name, parameters] = parseRule(rule);
            if (typeof name === 'string' && wanted.includes(name)) return [name, parameters];
        }
        return null;
    }

    /** @internal */
    shouldConvertToBoolean(parameter: string): boolean {
        return (this.rules.get(parameter) ?? []).includes('boolean');
    }

    // --- data --------------------------------------------------------------------

    getData(): Bag {
        return this.data;
    }

    getValue(attribute: string): unknown {
        const value = arrGet(this.data, attribute);
        return value === undefined ? null : value;
    }

    setValue(attribute: string, value: unknown): void {
        arrSet(this.data, attribute, value);
    }

    /** @internal What file rules know about an uploaded file value. */
    fileInfo(value: unknown): FileInfo | null {
        return isFile(value) ? (this.files.get(value) ?? null) : null;
    }

    protected async inspectFiles(value: unknown): Promise<void> {
        if (isFile(value)) {
            if (!this.files.has(value)) this.files.set(value, await inspectFile(value));
            return;
        }
        if (isArray(value)) for (const [, v] of entries(value)) await this.inspectFiles(v);
    }

    /** @internal Hash of the signed-in user's password for current_password. */
    async currentPasswordHash(guard: string | null): Promise<string | null> {
        return (await currentPasswordResolver(guard)) ?? null;
    }

    /** @internal Translator::get with the current locale. */
    translate(key: string): unknown {
        return translate(key, {}, getLocale());
    }

    // --- validating one attribute ---------------------------------------------------

    protected async validateAttribute(attribute: string, item: Item): Promise<void> {
        this.currentRule = item;
        const parsed = parseRule(item);
        const rule = parsed[0];
        let parameters = parsed[1];
        if (rule === '') return;
        if (typeof rule === 'string' && DEPENDENT_RULES.includes(rule)) {
            parameters = parameters.map((field) => encodeAttributeWithPlaceholder(field ?? ''));
            const keys = this.getExplicitKeys(attribute);
            if (keys.length > 0) parameters = parameters.map((field) => this.replaceAsterisks(field, keys));
        }
        const value = this.getValue(attribute);
        const validatable = this.isValidatable(rule, attribute, value);
        if (typeof rule !== 'string') {
            if (validatable) await this.validateUsingCustomRule(attribute, value, rule);
            return;
        }
        this.numericRules = [...DEFAULT_NUMERIC_RULES];
        if (!validatable) return;
        const method = validators[rule];
        if (!method) throw new Error(`Method Illuminate\\Validation\\Validator::validate${rule} does not exist.`);
        if (!(await method(this, attribute, value, parameters))) this.addFailure(attribute, rule, parameters);
    }

    protected replaceAsterisks(field: string, keys: string[]): string {
        // vsprintf(str_replace('*', '%s', $field), $keys)
        let i = 0;
        return field.split('*').reduce((acc, part, idx) => (idx === 0 ? part : `${acc}${keys[i++] ?? ''}${part}`), '');
    }

    protected getExplicitKeys(attribute: string): string[] {
        const primary = this.getPrimaryAttribute(attribute);
        const pattern = new RegExp(`^${pregQuote(primary, '/').split('\\*').join('([^\\.]*)')}`, 'u');
        const m = pattern.exec(attribute);
        return m ? m.slice(1) : [];
    }

    /** @internal The wildcard attribute an expanded attribute came from (or itself). */
    getPrimaryAttribute(attribute: string): string {
        if (!this.primaryCache) {
            this.primaryCache = new Map();
            for (const [unparsed, parsed] of this.implicitAttributes) {
                for (const expanded of parsed) if (!this.primaryCache.has(expanded)) this.primaryCache.set(expanded, unparsed);
            }
        }
        return this.primaryCache.get(attribute) ?? attribute;
    }

    protected isImplicit(rule: string | RuleContract): boolean {
        if (typeof rule !== 'string') return rule.implicit === true;
        return IMPLICIT_RULES.includes(rule);
    }

    protected isValidatable(rule: string | RuleContract, attribute: string, value: unknown): boolean {
        if (typeof rule === 'string' && EXCLUDE_RULES.includes(rule)) return true;
        return (
            this.presentOrRuleIsImplicit(rule, attribute, value) &&
            this.passesOptionalCheck(attribute) &&
            this.isNotNullIfMarkedAsNullable(rule, attribute) &&
            this.hasNotFailedPreviousRuleIfPresenceRule(rule, attribute)
        );
    }

    protected presentOrRuleIsImplicit(rule: string | RuleContract, attribute: string, value: unknown): boolean {
        if (typeof value === 'string' && phpTrim(value) === '') return this.isImplicit(rule);
        return arrHas(this.data, attribute) || this.isImplicit(rule);
    }

    protected passesOptionalCheck(attribute: string): boolean {
        if (!this.hasRule(attribute, ['Sometimes'])) return true;
        const data = initializeAndGatherData(attribute, this.data);
        return data.has(attribute) || Object.prototype.hasOwnProperty.call(this.data, attribute);
    }

    protected isNotNullIfMarkedAsNullable(rule: string | RuleContract, attribute: string): boolean {
        if (this.isImplicit(rule) || !this.hasRule(attribute, ['Nullable'])) return true;
        const value = arrGet(this.data, attribute, 0);
        return value !== null && value !== undefined;
    }

    protected hasNotFailedPreviousRuleIfPresenceRule(rule: string | RuleContract, attribute: string): boolean {
        return rule === 'Unique' || rule === 'Exists' ? !this.bag!.has(attribute) : true;
    }

    protected async validateUsingCustomRule(attribute: string, value: unknown, rule: RuleContract): Promise<void> {
        const originalAttribute = replacePlaceholderInString(attribute);
        const keepPlaceholders = ruleClassOf(rule) === 'Illuminate\\Validation\\Rules\\Password';
        const attr = keepPlaceholders ? attribute : originalAttribute;
        const shownValue = isArray(value) ? replacePlaceholders(value) : value;
        if (rule.setValidator) {
            if (attr !== originalAttribute) this.addCustomAttributes({ [attr]: this.customAttributes[originalAttribute] ?? originalAttribute });
            rule.setValidator(this);
        }
        if (rule.setData && !(rule instanceof InvokableValidationRule)) rule.setData(this.data);
        if (!(await rule.passes(attr, shownValue))) {
            const ruleClass = rule instanceof InvokableValidationRule ? rule.ruleClass : ruleClassOf(rule);
            const failed = this.failedRules.get(originalAttribute) ?? new Map();
            failed.set(ruleClass, []);
            this.failedRules.set(originalAttribute, failed);
            const local = this.getFromLocalArray(originalAttribute, ruleClass);
            let list = normaliseMessages((local ?? rule.message()) as Parameters<typeof normaliseMessages>[0]);
            if (list.length === 0) list = [[null, ruleClass]];
            for (const [key, message] of list) {
                const target = key ?? originalAttribute;
                this.bag!.add(target, this.makeReplacements(message, target, ruleClass, []));
            }
        }
    }

    protected shouldStopValidating(attribute: string): boolean {
        const cleaned = replacePlaceholderInString(attribute);
        if (this.hasRule(attribute, ['Bail'])) return this.bag!.has(cleaned);
        const failed = this.failedRules.get(cleaned);
        if (failed?.has('uploaded')) return true;
        return this.hasRule(attribute, IMPLICIT_RULES) && failed !== undefined && [...failed.keys()].some((r) => IMPLICIT_RULES.includes(r));
    }

    /** Validator::addFailure: records a failed rule and its message. */
    addFailure(attribute: string, rule: string, parameters: string[] = []): void {
        if (!this.bag) this.bag = new MessageBag();
        const withPlaceholders = attribute;
        const cleaned = replacePlaceholderInString(attribute);
        if (EXCLUDE_RULES.includes(rule)) {
            this.excludeAttributes.add(cleaned);
            return;
        }
        let params = parameters;
        if (DEPENDENT_RULES.includes(rule)) params = params.map((p) => p.split(DOT).join('.'));
        this.bag.add(cleaned, this.makeReplacements(this.getMessage(withPlaceholders, rule), cleaned, rule, params));
        const failed = this.failedRules.get(cleaned) ?? new Map();
        failed.set(rule, params);
        this.failedRules.set(cleaned, failed);
    }

    protected shouldBeExcluded(attribute: string): boolean {
        let prefix = '';
        for (const segment of attribute.split('.')) {
            prefix += segment;
            if (this.excludeAttributes.has(prefix)) return true;
            prefix += '.';
        }
        return false;
    }

    protected removeAttribute(attribute: string): void {
        arrForget(this.data, attribute);
        this.rules.delete(attribute);
    }

    // --- messages (FormatsMessages) ---------------------------------------------------

    protected getMessage(attribute: string, rule: string): string {
        const withPlaceholders = attribute;
        attribute = replacePlaceholderInString(attribute);
        const inline = this.getInlineMessage(attribute, rule);
        if (inline !== null && inline !== undefined) return inline as string;
        const lowerRule = snake(rule);
        const customKey = `validation.custom.${attribute}.${lowerRule}`;
        const isSize = SIZE_RULES.includes(rule);
        const customMessage = this.getCustomMessageFromTranslator(isSize ? [`${customKey}.${this.getAttributeType(attribute)}`, customKey] : [customKey]);
        if (customMessage !== customKey) return customMessage as string;
        if (isSize) return this.getSizeMessage(withPlaceholders, rule);
        const key = `validation.${lowerRule}`;
        const value = this.translate(key);
        if (value !== key) return value as string;
        const fallback = this.getFromLocalArray(attribute, lowerRule, this.fallbackMessages);
        return fallback && typeof fallback === 'string' ? fallback : key;
    }

    protected getInlineMessage(attribute: string, rule: string): unknown {
        const entry = this.getFromLocalArray(attribute, snake(rule));
        if (isArray(entry) && SIZE_RULES.includes(rule)) return (entry as Record<string, unknown>)[this.getAttributeType(attribute)] ?? null;
        return entry;
    }

    protected getFromLocalArray(attribute: string, lowerRule: string, source?: Messages): unknown {
        const src = source && Object.keys(source).length > 0 ? source : this.customMessages;
        const keys = [`${attribute}.${lowerRule}`, lowerRule, attribute];
        if (this.getAttributeType(attribute) !== 'file') {
            const base = lowerRule.includes('\\') ? lowerRule.slice(lowerRule.lastIndexOf('\\') + 1) : lowerRule;
            const shortRule = `${attribute}.${snake(base)}`;
            if (!keys.includes(shortRule)) keys.push(shortRule);
        }
        for (const key of keys) {
            for (const sourceKey of Object.keys(src)) {
                if (sourceKey.includes('*')) {
                    const pattern = new RegExp(`^${pregQuote(sourceKey, '#').split('\\*').join('([^.]*)')}$`, 'u');
                    if (pattern.test(key)) {
                        const message = src[sourceKey];
                        if (isArray(message)) return (message as Record<string, string>)[lowerRule] ?? null;
                        return message;
                    }
                    continue;
                }
                if (strIs(sourceKey, key)) {
                    const message = src[sourceKey];
                    if (sourceKey === attribute && isArray(message)) return (message as Record<string, string>)[lowerRule] ?? null;
                    return message;
                }
            }
        }
        return undefined;
    }

    protected getCustomMessageFromTranslator(keys: string[]): unknown {
        for (const key of keys) {
            const message = this.translate(key);
            if (message !== key) return message;
            const shortKey = key.replace(/^validation\.custom\./, '');
            const custom = this.translate('validation.custom');
            const dotted = isArray(custom) ? arrDot(custom) : new Map([['0', custom]]);
            for (const [k, m] of dotted) {
                if (shortKey === k || (k.includes('*') && strIs(k, shortKey))) return m;
            }
        }
        return keys[keys.length - 1];
    }

    protected getSizeMessage(attribute: string, rule: string): string {
        return this.translate(`validation.${snake(rule)}.${this.getAttributeType(attribute)}`) as string;
    }

    /** @internal numeric | array | file | string, for the size rules' messages. */
    getAttributeType(attribute: string): string {
        if (this.hasRule(attribute, this.numericRules)) return 'numeric';
        if (this.hasRule(attribute, ['Array', 'List'])) return 'array';
        if (isFile(this.getValue(attribute))) return 'file';
        return 'string';
    }

    /** FormatsMessages::makeReplacements. */
    makeReplacements(message: string, attribute: string, rule: string, parameters: string[]): string {
        let out = this.replaceAttributePlaceholder(message, this.getDisplayableAttribute(attribute));
        out = this.replaceInputPlaceholder(out, attribute);
        out = this.replaceIndexOrPosition(out, attribute, 'index', (n) => String(n));
        out = this.replaceIndexOrPosition(out, attribute, 'position', (n) => String(n + 1));
        out = this.replaceIndexOrPosition(out, attribute, 'ordinal-position', (n) => ordinal(n + 1));
        const replacer = replacers[rule];
        return replacer ? replacer(this, out, attribute, rule, parameters) : out;
    }

    protected replaceAttributePlaceholder(message: string, value: string): string {
        return strReplace([':attribute', ':ATTRIBUTE', ':Attribute'], [value, upper(value), ucfirst(value)], message);
    }

    protected replaceInputPlaceholder(message: string, attribute: string): string {
        if (!message.includes(':input')) return message;
        const actual = this.getValue(attribute);
        if (actual === null || ['string', 'number', 'boolean'].includes(typeof actual)) {
            return strReplace(':input', this.getDisplayableValue(attribute, actual), message);
        }
        return message;
    }

    protected replaceIndexOrPosition(message: string, attribute: string, placeholder: string, modifier: (n: number) => string): string {
        const lowerMessage = message.toLowerCase();
        if (!lowerMessage.includes(`:${placeholder}`) && !lowerMessage.includes(`-${placeholder}`)) return message;
        const words = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth'];
        let numericIndex = 1;
        let out = message;
        for (const segment of attribute.split('.')) {
            if (/^[ \t\n\r\v\f]*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[ \t\n\r\v\f]*$/.test(segment)) {
                const n = Math.trunc(Number(segment));
                if (numericIndex === 1) out = strIreplace(`:${placeholder}`, modifier(n), out);
                out = strIreplace(`:${words[numericIndex] ?? 'other'}-${placeholder}`, modifier(n), out);
                numericIndex++;
            }
        }
        return out;
    }

    /** FormatsMessages::getDisplayableAttribute. */
    getDisplayableAttribute(attribute: string): string {
        const primary = this.getPrimaryAttribute(attribute);
        const expected = attribute !== primary ? [attribute, primary] : [attribute];
        for (const name of expected) {
            const inline = this.getAttributeFromLocalArray(name);
            if (inline) return inline;
            const translated = this.getAttributeFromTranslations(name);
            if (translated) return translated;
        }
        if (this.implicitAttributes.has(primary)) return this.implicitAttributesFormatter ? this.implicitAttributesFormatter(attribute) : attribute;
        return snake(attribute).split('_').join(' ');
    }

    protected getAttributeFromTranslations(name: string): string | null {
        const attributes = this.translate('validation.attributes');
        if (!isArray(attributes)) return null;
        const dotted = Object.fromEntries(arrDot(attributes)) as Record<string, string>;
        return this.getAttributeFromLocalArray(name, dotted);
    }

    protected getAttributeFromLocalArray(attribute: string, source?: Record<string, string>): string | null {
        const src = source && Object.keys(source).length > 0 ? source : this.customAttributes;
        const direct = src[attribute];
        if (direct !== undefined && direct !== null) return phpTruthy(direct) ? direct : null;
        for (const sourceKey of Object.keys(src)) {
            if (sourceKey.includes('*')) {
                const pattern = new RegExp(`^${pregQuote(sourceKey, '#').split('\\*').join('([^.]*)')}$`, 'u');
                if (pattern.test(attribute)) return phpTruthy(src[sourceKey]) ? src[sourceKey] : null;
            }
        }
        return null;
    }

    /** FormatsMessages::getDisplayableValue. */
    getDisplayableValue(attribute: string, value: unknown): string {
        const asKey = value === null || value === undefined ? '' : typeof value === 'boolean' ? (value ? '1' : '0') : phpString(value);
        const custom = this.customValues[attribute]?.[asKey];
        if (custom !== undefined && custom !== null && !isArray(value)) return custom;
        if (isArray(value)) return 'array';
        const key = `validation.values.${attribute}.${phpString(value)}`;
        const line = this.translate(key);
        if (line !== key) return line as string;
        if (typeof value === 'boolean') return value ? 'true' : 'false';
        if (value === null || value === undefined) return 'empty';
        return phpString(value);
    }

    /** @internal */
    getAttributeList(values: string[]): string[] {
        return values.map((v) => this.getDisplayableAttribute(v));
    }

    // --- customisation ------------------------------------------------------------------

    setCustomMessages(messages: Messages): this {
        this.customMessages = { ...this.customMessages, ...messages };
        return this;
    }

    setAttributeNames(attributes: Attributes): this {
        this.customAttributes = attributes;
        return this;
    }

    addCustomAttributes(attributes: Attributes): this {
        this.customAttributes = { ...this.customAttributes, ...attributes };
        return this;
    }

    setValueNames(values: Record<string, Record<string, string>>): this {
        this.customValues = values;
        return this;
    }

    addCustomValues(values: Record<string, Record<string, string>>): this {
        this.customValues = { ...this.customValues, ...values };
        return this;
    }

    setImplicitAttributesFormatter(formatter: ((attribute: string) => string) | null = null): this {
        this.implicitAttributesFormatter = formatter;
        return this;
    }

    setFallbackMessages(messages: Messages): void {
        this.fallbackMessages = messages;
    }
}

function phpTruthy(value: unknown): boolean {
    return !(value === null || value === undefined || value === '' || value === '0' || value === false || value === 0);
}

/** Number::ordinal($n) with the 'en' NumberFormatter. */
function ordinal(n: number): string {
    const mod100 = n % 100;
    if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
    switch (n % 10) {
        case 1: return `${n}st`;
        case 2: return `${n}nd`;
        case 3: return `${n}rd`;
        default: return `${n}th`;
    }
}

/** Something with input like Illuminate\Http\Request (all() includes uploaded files). */
interface RequestLike {
    all(): Bag;
}

function isRequestLike(value: unknown): value is RequestLike {
    return typeof value === 'object' && value !== null && typeof (value as RequestLike).all === 'function';
}

/**
 * `$request->validate($rules)` / `Validator::validate($data, $rules)`: the validated
 * data, or a thrown ValidationException carrying Laravel's messages.
 */
export async function validate(data: Bag | RequestLike, rules: Rules, messages: Messages = {}, attributes: Attributes = {}): Promise<Bag> {
    const input = isRequestLike(data) ? data.all() : data;
    return Validator.make(input, rules, messages, attributes).validate();
}

/** `$request->validateWithBag($bag, $rules)`. */
export async function validateWithBag(errorBag: string, data: Bag | RequestLike, rules: Rules, messages: Messages = {}, attributes: Attributes = {}): Promise<Bag> {
    const input = isRequestLike(data) ? data.all() : data;
    return Validator.make(input, rules, messages, attributes).validateWithBag(errorBag);
}

/** True when the app runs in production (used by Password.defaults()). */
export function isProduction(): boolean {
    return hasConfig('app.env') ? config<string>('app.env') === 'production' : process.env.APP_ENV === 'production';
}
