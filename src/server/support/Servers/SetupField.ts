/** App\Support\Servers\SetupField (app/Support/Servers/SetupField.php): a value a setup profile takes. */
import type { RuleItem } from '@/server/laravel/validation';
import { InvalidArgumentException } from '@/server/models/exceptions';

export class SetupField {
    /** @param rules validation rules for its text */
    constructor(
        readonly name: string,
        readonly description: string,
        readonly rules: RuleItem[] = [],
        readonly required = true,
    ) {
        if (!/^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(name)) {
            throw new InvalidArgumentException(`A setup field's name is letters, digits and underscores, like apiToken: ${name} isn't.`);
        }
    }

    toArray(): { name: string; description: string; required: boolean } {
        return { name: this.name, description: this.description, required: this.required };
    }
}
