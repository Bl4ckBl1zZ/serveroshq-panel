/**
 * App\Support\Deploys\EnvFile (app/Support/Deploys/EnvFile.php): reads a pasted .env file the
 * way dotenv tools do: blank lines and comments skipped, an optional `export ` in front, single
 * quotes kept as they are, double quotes with escapes (\n, \t, \", \\), and quoted values that
 * run over several lines. An unquoted value ends at ` #`, which starts a comment.
 *
 * Lengths are bytes, like PHP's strlen.
 */
import { ltrim, rtrim } from '@/server/laravel/php';

const bytes = (s: string): number => Buffer.byteLength(s, 'utf8');

export interface ParsedEnv {
    variables: Record<string, string>;
    /** By line number (from 1). */
    errors: Record<number, string>;
}

export class EnvFile {
    static readonly phpClass = 'App\\Support\\Deploys\\EnvFile';

    static readonly NAME_PATTERN = '/^[A-Za-z_][A-Za-z0-9_]*$/';

    // Long enough for a private key or a certificate chain.
    static readonly MAX_VALUE_BYTES = 65536;

    static readonly MAX_VARIABLES = 200;

    static readonly MAX_BYTES = 512 * 1024;

    static parse(text: string): ParsedEnv {
        const variables = new Map<string, string>();
        const errors: Record<number, string> = {};
        if (bytes(text) > EnvFile.MAX_BYTES) {
            return { variables: {}, errors: { 1: 'That’s more than 512 KB of settings. Paste fewer at a time.' } };
        }

        const lines = text.split(/\r\n|\r|\n/);
        const count = lines.length;
        for (let i = 0; i < count; i++) {
            const number = i + 1;
            let line = ltrim(lines[i]);
            if (line === '' || line.startsWith('#')) continue;
            const exp = /^export\s+/.exec(line);
            if (exp !== null) line = line.slice(exp[0].length);

            const equals = line.indexOf('=');
            const name = equals === -1 ? line.trim() : rtrim(line.slice(0, equals));
            if (equals === -1 || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
                errors[number] = `Line ${number} should look like NAME=value.`;
                continue;
            }

            const rest = ltrim(line.slice(equals + 1));
            const quote = rest[0] ?? '';
            let value: string;
            if (quote === '"' || quote === "'") {
                const [quoted, end, closed] = EnvFile.quoted(lines, i, quote);
                if (!closed) {
                    errors[number] = `The value of ${name} on line ${number} opens a ${quote} quote that never closes.`;
                    break;
                }
                value = quoted;
                i = end;
            } else {
                value = rtrim(rest.replace(/\s+#[\s\S]*$/, ''));
            }

            if (bytes(value) > EnvFile.MAX_VALUE_BYTES) {
                errors[number] = `${name} is longer than 64 KB.`;
                continue;
            }
            variables.delete(name);
            variables.set(name, value);
            if (variables.size > EnvFile.MAX_VARIABLES) {
                errors[number] = `That’s more than ${EnvFile.MAX_VARIABLES} settings. Paste fewer at a time.`;
                break;
            }
        }

        return { variables: Object.fromEntries(variables), errors };
    }

    /** The text of a quoted value, which may run over the lines after it: the value, the line it ends on, and whether it closed. */
    private static quoted(lines: string[], start: number, quote: string): [string, number, boolean] {
        let first = ltrim(lines[start]);
        const exp = /^export\s+/.exec(first);
        if (exp !== null) first = first.slice(exp[0].length);
        let text = ltrim(first.slice(first.indexOf('=') + 1)).slice(1);
        let value = '';
        let line = start;

        for (;;) {
            const length = text.length;
            for (let at = 0; at < length; at++) {
                const char = text[at];
                if (quote === '"' && char === '\\' && at + 1 < length) {
                    const next = text[++at];
                    switch (next) {
                        case 'n':
                            value += '\n';
                            break;
                        case 'r':
                            value += '\r';
                            break;
                        case 't':
                            value += '\t';
                            break;
                        case '"':
                        case '\\':
                        case '$':
                        case '`':
                            value += next;
                            break;
                        default:
                            value += `\\${next}`;
                    }
                    continue;
                }
                if (char === quote) return [value, line, true];
                value += char;
            }
            if (++line >= lines.length || bytes(value) > EnvFile.MAX_VALUE_BYTES) {
                return [value, line, false];
            }
            value += '\n';
            text = lines[line];
        }
    }

    /** One value written so parse() reads it back the same: plain when it can be, in double quotes with escapes otherwise. */
    static line(name: string, value: string): string {
        if (value !== '' && /^[A-Za-z0-9_.,:/@%+=-]+$/.test(value)) {
            return `${name}=${value}`;
        }
        const escaped = value.replace(/[\\"$`\n\r\t]/g, (c) => ({ '\\': '\\\\', '"': '\\"', $: '\\$', '`': '\\`', '\n': '\\n', '\r': '\\r', '\t': '\\t' })[c]!);

        return `${name}="${escaped}"`;
    }
}
