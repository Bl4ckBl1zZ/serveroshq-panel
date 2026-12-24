/**
 * App\Support\Servers\SetupProfile (app/Support/Servers/SetupProfile.php): something a new
 * cloud server can install on its first start, after ServerOS. Packages add them with
 * extensions.addSetupProfile (see docs/extensions.md).
 */
import { type RuleItem, ValidationException, Validator } from '@/server/laravel/validation';
import { InvalidArgumentException } from '@/server/models/exceptions';
import type { SetupField } from './SetupField';

const MAX_VALUE = 4096;

const quote = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'";

export interface SetupProfileInput {
    key: string;
    label: string;
    description: string;
    fields: SetupField[];
    /** The shell lines, given the values already quoted for the shell. */
    lines: (values: Record<string, string>) => string[];
}

export class SetupProfile {
    readonly key: string;
    readonly label: string;
    readonly description: string;
    readonly fields: SetupField[];
    private readonly lines: SetupProfileInput['lines'];

    constructor(input: SetupProfileInput) {
        if (!/^[a-z][a-z0-9-]{0,39}$/.test(input.key)) {
            throw new InvalidArgumentException(`A setup profile's key is lowercase with dashes, like my-app: ${input.key} isn't.`);
        }
        this.key = input.key;
        this.label = input.label;
        this.description = input.description;
        this.fields = input.fields;
        this.lines = input.lines;
    }

    toArray(): { key: string; label: string; description: string; fields: ReturnType<SetupField['toArray']>[] } {
        return { key: this.key, label: this.label, description: this.description, fields: this.fields.map((field) => field.toArray()) };
    }

    /** @throws ValidationException */
    async script(values: Record<string, unknown>): Promise<string> {
        const names = this.fields.map((field) => field.name);
        if (Object.keys(values).some((name) => !names.includes(name))) {
            throw ValidationException.withMessages({
                setup: names.length === 0 ? `The setup profile ${this.key} takes no values.` : `The setup profile ${this.key} only takes these values: ${names.join(', ')}.`,
            });
        }

        // A line break in a value, Unicode ones included, would end the YAML block the script is in.
        const rules: Record<string, RuleItem[]> = {};
        for (const field of this.fields) {
            rules[field.name] = ['bail', field.required ? 'required' : 'nullable', 'string', 'max:' + MAX_VALUE, 'not_regex:/[\\p{Cc}\\p{Zl}\\p{Zp}]/u', ...field.rules];
        }
        const valid = await Validator.make(values, rules, {}, Object.fromEntries(names.map((name) => [name, name]))).validate();
        const quoted = Object.entries(valid).flatMap(([name, value]): [string, string][] => (typeof value === 'string' ? [[name, quote(value)]] : []));

        return this.lines(Object.fromEntries(quoted)).join('\n');
    }
}
