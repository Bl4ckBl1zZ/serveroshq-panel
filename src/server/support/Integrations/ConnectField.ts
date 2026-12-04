/**
 * App\Support\Integrations\ConnectField (app/Support/Integrations/ConnectField.php): one
 * field of a provider's connect form. Secret fields are stored encrypted with the
 * account's credentials and never sent back to the browser. PHP's named
 * arguments are one options object here, with the same names and defaults.
 *
 *   new ConnectField({ key: 'token', label: __('API token'), rules: ['required', 'string'] })
 */
export interface ConnectFieldOption {
    value: string;
    label: string;
    link?: string | null;
}

export interface ConnectFieldInput {
    key: string;
    label: string;
    secret?: boolean;
    help?: string | null;
    link?: string | null;
    linkLabel?: string | null;
    placeholder?: string | null;
    rules?: string[];
    value?: string | null;
    options?: ConnectFieldOption[];
    snippet?: string | null;
    snippetLabel?: string | null;
}

export class ConnectField {
    readonly key: string;
    readonly label: string;
    readonly secret: boolean;
    readonly help: string | null;
    readonly link: string | null;
    readonly linkLabel: string | null;
    readonly placeholder: string | null;
    readonly rules: string[];
    readonly value: string | null;
    readonly options: ConnectFieldOption[];
    readonly snippet: string | null;
    readonly snippetLabel: string | null;

    constructor(input: ConnectFieldInput) {
        this.key = input.key;
        this.label = input.label;
        this.secret = input.secret ?? true;
        this.help = input.help ?? null;
        this.link = input.link ?? null;
        this.linkLabel = input.linkLabel ?? null;
        this.placeholder = input.placeholder ?? null;
        this.rules = input.rules ?? ['required', 'string', 'max:500'];
        this.value = input.value ?? null;
        this.options = input.options ?? [];
        this.snippet = input.snippet ?? null;
        this.snippetLabel = input.snippetLabel ?? null;
    }

    toArray(): Record<string, unknown> {
        return {
            key: this.key,
            label: this.label,
            secret: this.secret,
            help: this.help,
            link: this.link,
            linkLabel: this.linkLabel,
            placeholder: this.placeholder,
            value: this.secret ? null : this.value,
            required: this.rules.includes('required'),
            options: this.options,
            snippet: this.snippet,
            snippetLabel: this.snippetLabel,
        };
    }
}
