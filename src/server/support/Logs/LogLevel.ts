/**
 * App\Support\Logs\LogLevel (app/Support/Logs/LogLevel.php): the level a log line shows,
 * from the journald priority when it says more than "info", else from the line's head.
 *
 *   LogLevel.detect('[ERROR] boom');        // 'error'
 *   LogLevel.detect('anything', 3);         // 'error'
 */

/** PHP substr($line, 0, $bytes), read byte for byte like a non-/u regex does (latin1). */
function headBytes(line: string, bytes: number): string {
    return Buffer.from(line, 'utf8').subarray(0, bytes).toString('latin1');
}

const WORDS = 'fatal|panic|crit(?:ical)?|emerg(?:ency)?|alert|error|err|severe|warn(?:ing)?|debug|trace|info|notice';
const SHOUTED = new RegExp(`(?<![A-Za-z])(${WORDS.toUpperCase().replace(/\(\?:/g, '(?:')})(?![A-Za-z])`);
const MARKED = new RegExp(`[\\[(<](${WORDS})[\\])>]|(?:^|\\s)(${WORDS}):|^(${WORDS})\\b`, 'i');
const KEYED = /"?(?:level|severity|lvl)"?\s*[:=]\s*"?(\w+)/i;
const TRACE = /^(?:Traceback|Exception|Uncaught|PHP (?:Fatal|Parse) error)|^\s+at\s+\S+\(/;

/** PHP's end($match): the last group that took part (trailing unmatched groups are dropped). */
function lastGroup(match: RegExpExecArray): string {
    for (let i = match.length - 1; i >= 0; i--) if (match[i] !== undefined) return match[i];
    return '';
}

export class LogLevel {
    static detect(line: string, priority: number | null = null): string {
        if (priority !== null && priority >= 0 && priority <= 7 && priority !== 5 && priority !== 6) {
            if (priority <= 3) return 'error';
            if (priority === 4) return 'warn';
            return 'debug';
        }

        const head = headBytes(line, 160);

        const keyed = KEYED.exec(head);
        if (keyed) return LogLevel.fromWord(keyed[1]) ?? 'info';

        const match = SHOUTED.exec(head) ?? MARKED.exec(head);
        if (match) return LogLevel.fromWord(lastGroup(match)) ?? 'info';

        if (TRACE.test(line)) return 'error';

        return 'info';
    }

    private static fromWord(word: string): string | null {
        if (/^[0-9]+$/.test(word)) {
            const number = Number.parseInt(word, 10);
            if (number >= 50) return 'error';
            if (number >= 40) return 'warn';
            if (number >= 30) return 'info';
            if (number >= 10) return 'debug';
            return null;
        }

        switch (word.toLowerCase()) {
            case 'fatal': case 'panic': case 'crit': case 'critical': case 'emerg': case 'emergency': case 'alert': case 'error': case 'err': case 'severe': case 'e':
                return 'error';
            case 'warn': case 'warning': case 'w':
                return 'warn';
            case 'debug': case 'trace': case 'd':
                return 'debug';
            case 'info': case 'notice': case 'i':
                return 'info';
            default:
                return null;
        }
    }
}
