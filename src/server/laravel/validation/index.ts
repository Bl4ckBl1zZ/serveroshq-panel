/**
 * Laravel validation for the port: Validator, Rule, Password, ValidationException.
 *
 *   import { validate, Validator, Rule, Password } from '@/server/laravel/validation';
 *   const data = await validate(req, { name: ['required', 'string', 'max:255'] });
 */
export { Validator, validate, validateWithBag, resolveCurrentPasswordUsing, ValidatedInput, type Rules, type RuleSet, type RuleItem, type Messages, type Attributes } from './Validator';
export { Rule, In, NotIn, Unique, Exists, Enum, RequiredIf, ProhibitedIf, ExcludeIf, Dimensions, ArrayRule, type EnumType, type QueryCallback } from './Rules';
export { Password, notPwnedVerifier, type UncompromisedVerifier } from './Password';
export { MessageBag } from './MessageBag';
export { ValidationException, type ErrorBag } from './ValidationException';
export {
    PotentiallyTranslatedString,
    ClosureValidationRule,
    InvokableValidationRule,
    type FailFn,
    type ValidationRule,
    type RuleContract,
    type ClosureRule,
} from './CustomRules';
export { pcre, pregMatch } from './pcre';
