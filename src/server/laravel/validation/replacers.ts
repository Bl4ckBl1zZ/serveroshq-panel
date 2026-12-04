/**
 * Illuminate\Validation\Concerns\ReplacesAttributes: the per-rule placeholder
 * replacements (`:min`, `:values`, `:other`, `:date`...), keyed by studly rule name.
 */
import { strtotime } from './dates';
import { getSize, parseNamedParameters } from './validators';
import { arrGet, isArray, phpString, strReplace, ucfirst, upper } from './support';
import type { Validator } from './Validator';

type Replacer = (v: Validator, message: string, attribute: string, rule: string, parameters: string[]) => string;

function replaceWhileKeepingCase(message: string, mapping: Record<string, string>): string {
    const fns = [(s: string) => s, upper, ucfirst];
    const cases: string[] = [];
    const replacements: string[] = [];
    for (const placeholder of Object.keys(mapping)) for (const fn of fns) cases.push(`:${fn(placeholder)}`);
    for (const parameter of Object.values(mapping)) for (const fn of fns) replacements.push(fn(parameter));
    return strReplace(cases, replacements, message);
}

const acceptedIf: Replacer = (v, message, _attribute, _rule, parameters) => {
    const value = v.getDisplayableValue(parameters[0], arrGet(v.data, parameters[0]));
    const other = v.getDisplayableAttribute(parameters[0]);
    return replaceWhileKeepingCase(message, { other, value });
};

const between: Replacer = (_v, message, _a, _r, parameters) => strReplace([':min', ':max'], parameters, message);

const missingUnless: Replacer = (v, message, _a, _r, parameters) =>
    strReplace([':other', ':value'], [v.getDisplayableAttribute(parameters[0]), v.getDisplayableValue(parameters[0], parameters[1])], message);

const valuesList = (separator: string): Replacer => (v, message, _a, _r, parameters) => {
    const list = v.getAttributeList(parameters);
    return strReplace([':values', ':VALUES', ':Values'], [list.join(separator), upper(list.join(separator)), list.map(ucfirst).join(separator)], message);
};

const replaceIn: Replacer = (v, message, attribute, _r, parameters) => {
    const shown = parameters.map((p) => v.getDisplayableValue(attribute, p));
    return strReplace([':values', ':VALUES', ':Values'], [shown.join(', '), upper(shown.join(', ')), shown.map(ucfirst).join(', ')], message);
};

const requiredIfAccepted: Replacer = (v, message, _a, _r, parameters) => replaceWhileKeepingCase(message, { other: v.getDisplayableAttribute(parameters[0]) });

const requiredUnless: Replacer = (v, message, _a, _r, parameters) => {
    const other = v.getDisplayableAttribute(parameters[0]);
    const vals = parameters.slice(1).map((value) => v.getDisplayableValue(parameters[0], value));
    return strReplace(
        [':other', ':OTHER', ':Other', ':values', ':VALUES', ':Values'],
        [other, upper(other), ucfirst(other), vals.join(', '), upper(vals.join(', ')), vals.map(ucfirst).join(', ')],
        message,
    );
};

const gt: Replacer = (v, message, attribute, _r, parameters) => {
    const value = v.getValue(parameters[0]);
    if (value === null || value === undefined) return strReplace(':value', v.getDisplayableAttribute(parameters[0]), message);
    return strReplace(':value', phpString(getSize(v, attribute, value)), message);
};

const before: Replacer = (v, message, attribute, _r, parameters) => {
    if (!strtotime(parameters[0])) return strReplace(':date', v.getDisplayableAttribute(parameters[0]), message);
    return strReplace(':date', v.getDisplayableValue(attribute, parameters[0]), message);
};

const same: Replacer = (v, message, _a, _r, parameters) => replaceWhileKeepingCase(message, { other: v.getDisplayableAttribute(parameters[0]) });

const single = (placeholder: string): Replacer => (_v, message, _a, _r, parameters) => strReplace(placeholder, parameters[0] ?? '', message);

export const replacers: Record<string, Replacer> = {
    AcceptedIf: acceptedIf,
    DeclinedIf: acceptedIf,
    Between: between,
    DateFormat: single(':format'),
    Decimal: (_v, message, _a, _r, parameters) => strReplace(':decimal', parameters[1] !== undefined ? `${parameters[0]}-${parameters[1]}` : parameters[0], message),
    Different: same,
    Digits: single(':digits'),
    DigitsBetween: between,
    Encoding: single(':encoding'),
    Extensions: (_v, message, _a, _r, parameters) => strReplace(':values', parameters.join(', '), message),
    Min: single(':min'),
    MinDigits: single(':min'),
    Max: single(':max'),
    MaxDigits: single(':max'),
    MissingIf: acceptedIf,
    MissingUnless: missingUnless,
    MissingWith: valuesList(' / '),
    MissingWithAll: valuesList(' / '),
    MultipleOf: single(':value'),
    In: replaceIn,
    NotIn: replaceIn,
    InArray: (v, message, _a, _r, parameters) => replaceWhileKeepingCase(message, { other: v.getDisplayableAttribute(parameters[0]) }),
    InArrayKeys: replaceIn,
    ArrayKeys: (v, message, attribute, rule, parameters) => {
        const replaced = replaceIn(v, message, attribute, rule, parameters);
        const value = v.getValue(attribute);
        const allowed = new Set(parameters);
        const unexpected = isArray(value) ? Object.keys(value).filter((k) => !allowed.has(k)) : [];
        return replaceWhileKeepingCase(replaced, { unexpected: unexpected.map((k) => v.getDisplayableValue(attribute, k)).join(', ') });
    },
    RequiredArrayKeys: replaceIn,
    Mimetypes: (_v, message, _a, _r, parameters) => strReplace(':values', parameters.join(', '), message),
    Mimes: (_v, message, _a, _r, parameters) => strReplace(':values', parameters.join(', '), message),
    PresentIf: acceptedIf,
    PresentUnless: missingUnless,
    PresentWith: valuesList(' / '),
    PresentWithAll: valuesList(' / '),
    RequiredWith: valuesList(' / '),
    RequiredWithAll: valuesList(' / '),
    RequiredWithout: valuesList(' / '),
    RequiredWithoutAll: valuesList(' / '),
    Size: single(':size'),
    Gt: gt,
    Lt: gt,
    Gte: gt,
    Lte: gt,
    RequiredIf: acceptedIf,
    RequiredIfAccepted: requiredIfAccepted,
    RequiredIfDeclined: requiredIfAccepted,
    RequiredUnless: requiredUnless,
    ProhibitedIf: acceptedIf,
    ProhibitedIfAccepted: requiredIfAccepted,
    ProhibitedIfDeclined: requiredIfAccepted,
    ProhibitedUnless: requiredUnless,
    Prohibits: (v, message, _a, _r, parameters) => {
        const list = v.getAttributeList(parameters);
        return strReplace([':other', ':OTHER', ':Other'], [list.join(' / '), upper(list.join(' / ')), list.map(ucfirst).join(' / ')], message);
    },
    Same: same,
    Before: before,
    BeforeOrEqual: before,
    After: before,
    AfterOrEqual: before,
    DateEquals: before,
    Dimensions: (_v, message, _a, _r, parameters) => {
        let out = message;
        for (const [key, value] of Object.entries(parseNamedParameters(parameters))) out = strReplace(`:${key}`, value ?? '', out);
        return out;
    },
    EndsWith: replaceIn,
    DoesntEndWith: replaceIn,
    StartsWith: replaceIn,
    DoesntStartWith: replaceIn,
    DoesntContain: replaceIn,
};
