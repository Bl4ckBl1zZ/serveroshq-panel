/**
 * App\Support\Logs\LogSkipRules (app/Support/Logs/LogSkipRules.php): the log lines a
 * machine's daemon drops before sending, by service (a glob) or by pattern (a regex).
 *
 *   LogSkipRules.fromInput({ services: ['nginx*'], patterns: [{ pattern: 'GET /health' }] });
 *   LogSkipRules.matchesService('nginx*', 'nginx.service');   // true
 */
import { ValidationException } from '@/server/laravel/validation/ValidationException';
import { pcre } from '@/server/laravel/validation/pcre';
import { strval } from '@/server/laravel/php';

export interface SkipPattern {
    service: string | null;
    pattern: string;
}

export interface Rules {
    services: string[];
    patterns: SkipPattern[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** PHP's (array) cast, as a list of its values. */
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : value === null || value === undefined ? [] : [value]);

/** mb_strlen. */
const mbLength = (s: string): number => Array.from(s).length;

/** PHP trim(). */
const trim = (s: string): string => s.replace(/^[ \t\n\r\0\x0B]+|[ \t\n\r\0\x0B]+$/g, '');

export class LogSkipRules {
    static readonly MAX_RULES = 100;

    static readonly MAX_LENGTH = 300;

    static none(): Rules {
        return { services: [], patterns: [] };
    }

    static fromInput(input: Record<string, unknown>): Rules {
        const services = [...new Set(listOf(input.services ?? []).map((s) => trim(strval(s))).filter((s) => s !== ''))];

        const patterns: SkipPattern[] = [];
        const errors: Record<string, string> = {};
        listOf(input.patterns ?? []).forEach((rule, i) => {
            const pattern = strval(isRecord(rule) ? (rule.pattern ?? '') : '');
            const service = trim(strval(isRecord(rule) ? (rule.service ?? '') : ''));
            if (trim(pattern) === '') return;
            const problem = LogSkipRules.problem(pattern);
            if (problem !== null) errors[`patterns.${i}.pattern`] = problem;
            patterns.push({ service: service === '' ? null : service, pattern });
        });

        if (services.length > LogSkipRules.MAX_RULES) errors.services = `Up to ${LogSkipRules.MAX_RULES} services.`;
        if (patterns.length > LogSkipRules.MAX_RULES) errors.patterns = `Up to ${LogSkipRules.MAX_RULES} patterns.`;
        for (const service of services) {
            if (mbLength(service) > LogSkipRules.MAX_LENGTH) errors.services = `Keep each service under ${LogSkipRules.MAX_LENGTH} characters.`;
        }
        if (Object.keys(errors).length > 0) throw ValidationException.withMessages(errors);

        return { services, patterns };
    }

    static fromDaemon(reported: Record<string, unknown> | null): Rules {
        const services = listOf(reported?.services ?? []).filter((s): s is string => typeof s === 'string');
        const patterns: SkipPattern[] = [];
        for (const rule of listOf(reported?.patterns ?? [])) {
            if (isRecord(rule) && typeof rule.pattern === 'string') {
                patterns.push({ service: typeof rule.service === 'string' ? rule.service : null, pattern: rule.pattern });
            }
        }

        return { services, patterns };
    }

    static isEmpty(rules: Rules): boolean {
        return rules.services.length === 0 && rules.patterns.length === 0;
    }

    static added(before: Rules, after: Rules): Rules {
        const had = before.services.map((s) => s.toLowerCase());
        const key = (rule: SkipPattern) => `${strval(rule.service).toLowerCase()}\0${rule.pattern}`;
        const hadPatterns = before.patterns.map(key);

        return {
            services: after.services.filter((s) => !had.includes(s.toLowerCase())),
            patterns: after.patterns.filter((rule) => !hadPatterns.includes(key(rule))),
        };
    }

    static matchesService(rule: string, name: string): boolean {
        rule = trim(rule).toLowerCase();
        name = name.replace(/^\/+/, '').toLowerCase();

        return LogSkipRules.glob(rule, name) || (name.endsWith('.service') && LogSkipRules.glob(rule, name.slice(0, -'.service'.length)));
    }

    private static glob(pattern: string, text: string): boolean {
        const parts = pattern.split('*');
        if (parts.length === 1) return pattern === text;
        const first = parts[0];
        const last = parts[parts.length - 1];
        if (!text.startsWith(first) || !text.slice(first.length).endsWith(last)) return false;
        let rest = text.slice(first.length, text.length - last.length);
        for (const part of parts.slice(1, -1)) {
            const at = part === '' ? 0 : rest.indexOf(part);
            if (at === -1) return false;
            rest = rest.slice(at + part.length);
        }

        return true;
    }

    static problem(pattern: string): string | null {
        if (mbLength(pattern) > LogSkipRules.MAX_LENGTH) return `Keep patterns under ${LogSkipRules.MAX_LENGTH} characters.`;
        if (/\(\?<?[=!]|\(\?>|\\[1-9]|\\k[<{']/.test(pattern)) return 'Look-ahead, look-behind and backreferences aren’t supported.';
        try {
            pcre(`\x01${pattern}\x01u`);
        } catch {
            return 'That isn’t a valid regular expression.';
        }

        return null;
    }
}
