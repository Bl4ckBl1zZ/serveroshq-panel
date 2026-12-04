/**
 * The validation API around the engine: rule objects' strings (as PHP casts
 * them), validate() / ValidationException, safe(), MessageBag, Password
 * defaults. Expected values were taken from the PHP oracle.
 */
import { describe, expect, it } from 'vitest';
import { MachineEnvironment } from '@/server/enums';
import { setConfig } from '@/server/laravel/config';
import { MessageBag, Password, Rule, ValidatedInput, ValidationException, Validator, validate } from '@/server/laravel/validation';

describe('rule objects cast to Laravel rule strings', () => {
    it('matches PHP', () => {
        expect(Rule.in(['a', 'b"c', 1, true]).toRuleString()).toBe('in:"a","b""c","1","1"');
        expect(Rule.notIn(['x']).toRuleString()).toBe('not_in:"x"');
        expect(Rule.unique('users', 'email').ignore(5).toRuleString()).toBe('unique:users,email,"5",id');
        expect(Rule.unique('users').ignore('ab"c', 'uuid').where('team_id', 3).whereNull('deleted_at').whereNot('kind', 'x').toRuleString()).toBe(
            'unique:users,NULL,"ab\\"c",uuid,team_id,"3",deleted_at,"NULL",kind,"!x"',
        );
        expect(Rule.exists('machines', 'id').where('workspace_id', 7).where('flag', false).toRuleString()).toBe('exists:machines,id,workspace_id,"7",flag,"0"');
        expect(Rule.dimensions({ max_width: 100 }).ratio(1.5).toRuleString()).toBe('dimensions:max_width=100,ratio=1.5');
        expect(Rule.array(['a', 'b']).min(1).toRuleString()).toBe('array:a,b|min:1');
        expect(Rule.enum(MachineEnvironment).toRuleString()).toBe('in:"production","staging","development"');
        expect(Rule.requiredIf(true).toRuleString()).toBe('required');
        expect(Rule.requiredIf(() => false).toRuleString()).toBe('');
    });
});

describe('Password', () => {
    it('builds the passwordrules attribute like PHP', () => {
        expect(Password.min(12).mixedCase().letters().numbers().symbols().toPasswordRulesString()).toBe('minlength: 12; required: lower; required: upper; required: digit; required: special;');
        expect(Password.min(8).letters().max(64).toPasswordRulesString()).toBe('minlength: 8; maxlength: 64; required: lower;');
        expect(Password.default().toPasswordRulesString()).toBe('minlength: 8;');
    });

    it('uses the strong default in production (AppServiceProvider::configureDefaults)', () => {
        setConfig({ 'app.env': 'production' });
        expect(Password.default().appliedRules()).toMatchObject({ min: 12, mixedCase: true, letters: true, numbers: true, symbols: true, uncompromised: true });
        setConfig({ 'app.env': 'testing' });
        expect(Password.default().appliedRules()).toMatchObject({ min: 8, mixedCase: false, uncompromised: false });
    });

    it('lets the default be replaced and restored', () => {
        Password.defaults(() => Password.min(10).numbers());
        expect(Password.default().toPasswordRulesString()).toBe('minlength: 10; required: digit;');
        Password.resetDefaults();
        expect(Password.default().toPasswordRulesString()).toBe('minlength: 8;');
    });
});

describe('validate() and ValidationException', () => {
    it('throws with every error and the summary message', async () => {
        const error = await validate({ a: '' }, { a: 'required', b: 'required', c: 'required' }).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ValidationException);
        expect((error as ValidationException).message).toBe('The a field is required. (and 2 more errors)');
        expect((error as ValidationException).errors).toEqual({ a: ['The a field is required.'], b: ['The b field is required.'], c: ['The c field is required.'] });
        expect((error as ValidationException).status).toBe(422);
    });

    it('reads input from a request (all() includes files)', async () => {
        const req = { all: () => ({ name: 'Ada', extra: 1 }) };
        await expect(validate(req, { name: 'required|string' })).resolves.toEqual({ name: 'Ada' });
    });

    it('returns only validated keys, like validated() and safe()', async () => {
        const v = Validator.make({ a: 'x', b: { c: 1, d: 2 } }, { a: 'string', 'b.c': 'integer' });
        expect(await v.validated()).toEqual({ a: 'x', b: { c: 1 } });
        const safe = (await v.safe()) as ValidatedInput;
        expect(safe.only(['a'])).toEqual({ a: 'x' });
        expect(safe.except(['a'])).toEqual({ b: { c: 1 } });
        expect(safe.all()).toEqual({ a: 'x', b: { c: 1 } });
    });

    it('validated() throws when the data is invalid', async () => {
        await expect(Validator.make({}, { a: 'required' }).validated()).rejects.toBeInstanceOf(ValidationException);
    });

    it('validateWithBag names the error bag', async () => {
        const error = (await Validator.make({}, { a: 'required' })
            .validateWithBag('updatePassword')
            .catch((e: unknown) => e)) as ValidationException;
        expect(error.errorBag).toBe('updatePassword');
    });

    it('errors() needs a run first', () => {
        expect(() => Validator.make({}, {}).errors()).toThrow();
    });

    it('records failed rules', async () => {
        const v = Validator.make({ a: 'x' }, { a: 'integer|min:3' });
        await v.passes();
        expect(v.failed()).toEqual({ a: { Integer: [], Min: ['3'] } });
    });

    it('rejects unknown rules when they run', async () => {
        await expect(Validator.make({ a: 'x' }, { a: 'no_such_rule' }).passes()).rejects.toThrow('Method Illuminate\\Validation\\Validator::validateNoSuchRule does not exist.');
    });

    it('reads array-form rules like ValidationRuleParser::parseArrayRule', async () => {
        const run = async (data: Record<string, unknown>, rules: Record<string, unknown>) => {
            const v = Validator.make(data, rules as never);
            return [await v.passes(), v.errors().toArray()];
        };
        expect(await run({ a: 'xxxxxxxxx' }, { a: [['max', 5]] })).toEqual([false, { a: ['The a field must not be greater than 5 characters.'] }]);
        expect(await run({ a: 'b,c' }, { a: ['required', ['in', 'b,c']] })).toEqual([true, {}]);
        expect(await run({ a: '7' }, { a: [[' int '], ['between', 1, 5]] })).toEqual([false, { a: ['The a field must be between 1 and 5.'] }]);
        expect(await run({ a: 'x' }, { a: [['regex', '/^\\d+$/']] })).toEqual([false, { a: ['The a field format is invalid.'] }]);
    });

    it('does not modify the input data', async () => {
        const data = { items: [{ name: 'a' }], 'x.y': 1 };
        await Validator.make(data, { 'items.*.name': 'string', items: 'exclude' }).passes();
        expect(data).toEqual({ items: [{ name: 'a' }], 'x.y': 1 });
    });
});

describe('MessageBag', () => {
    it('behaves like Illuminate\\Support\\MessageBag', () => {
        const bag = new MessageBag({ email: ['Bad email.'], 'items.0.name': 'Missing.', 'items.1.name': ['Too long.'] });
        bag.add('email', 'Bad email.');
        bag.add('email', 'Taken.');
        expect(bag.get('email')).toEqual(['Bad email.', 'Taken.']);
        expect(bag.first('email')).toBe('Bad email.');
        expect(bag.first()).toBe('Bad email.');
        expect(bag.first('nope')).toBe('');
        expect(bag.has('email')).toBe(true);
        expect(bag.has(['email', 'nope'])).toBe(false);
        expect(bag.hasAny(['nope', 'email'])).toBe(true);
        expect(bag.get('items.*.name')).toEqual({ 'items.0.name': ['Missing.'], 'items.1.name': ['Too long.'] });
        expect(bag.first('items.*.name')).toBe('Missing.');
        expect(bag.all()).toEqual(['Bad email.', 'Taken.', 'Missing.', 'Too long.']);
        expect(bag.keys()).toEqual(['email', 'items.0.name', 'items.1.name']);
        expect(bag.count()).toBe(4);
        expect(JSON.parse(JSON.stringify(bag))).toEqual(bag.toArray());
        expect(new MessageBag().isEmpty()).toBe(true);
    });
});
