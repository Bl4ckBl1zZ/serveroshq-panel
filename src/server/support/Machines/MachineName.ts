/**
 * App\Support\Machines\MachineName (app/Support/Machines/MachineName.php).
 *
 * A machine's name is shown everywhere and also names its folder of backups, so it goes to
 * machines as part of a path. It is one line of text: no line breaks, tabs or other control
 * characters, saved or sent.
 *
 *   MachineName.clean('web\n1')          // 'web 1'
 *   name: ['required', 'string', 'max:255', MachineName.rule()]
 */
import { strval, trim } from '@/server/laravel/php';
import type { FailFn } from '@/server/laravel/validation/CustomRules';

/** Line breaks, control and invisible formatting characters. */
const NOT_TEXT = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** Half of a surrogate pair on its own: what invalid UTF-8 becomes in a JS string. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

export class MachineName {
    static readonly phpClass = 'App\\Support\\Machines\\MachineName';

    static readonly MESSAGE = 'A name is one line of text, with no line breaks or control characters.';

    static valid(name: unknown): boolean {
        // mb_check_encoding($name, 'UTF-8'): no half of a surrogate pair on its own.
        return typeof name === 'string' && name.replace(LONE_SURROGATE, '') === name && !NOT_TEXT.test(name);
    }

    /** The name as one line: each run of those characters becomes a space. */
    static clean(name: unknown): string {
        let text = typeof name === 'string' || typeof name === 'number' || typeof name === 'boolean' ? strval(name) : '';
        // mb_convert_encoding($name, 'UTF-8', 'UTF-8') puts a "?" for what isn't UTF-8.
        text = text.replace(LONE_SURROGATE, '?');
        text = text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ');

        return trim(text.replace(/ {2,}/g, ' '));
    }

    /** A validation rule for a name someone types. */
    static rule(): (attribute: string, value: unknown, fail: FailFn) => void {
        return (_attribute: string, value: unknown, fail: FailFn): void => {
            if (!MachineName.valid(value)) fail(MachineName.MESSAGE);
        };
    }
}
