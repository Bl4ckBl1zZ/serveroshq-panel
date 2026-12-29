/**
 * PCRE (preg_match) patterns as JS RegExps, for `regex:` / `not_regex:` rules
 * and the app's *_PATTERN constants.
 *
 *   pcre('/^[a-z0-9-]+$/i').test(value)      // preg_match($pattern, $value) === 1
 *
 * Handles delimiters (including bracket pairs and `#`, `~`), the flags
 * i m s x u D U(not supported) A, and the places where JS and PCRE disagree:
 *   - `$` also matches before a final "\n" in PCRE (unless D or m);
 *   - `.` excludes only "\n" in PCRE (JS also excludes \r, U+2028, U+2029);
 *   - `\s` is ASCII whitespace in PCRE without /u (JS includes NBSP etc.);
 *   - with /u PHP turns on UCP, so \d \w \s \b are Unicode-aware;
 *   - `\A`, `\z`, `\Z`, `\h`, `\v`, `\R`, `\x{...}`, `\e`, `\0`, `\Q..\E`, POSIX
 *     classes, `(?P<name>`, `(?#...)`, leading inline flags;
 *   - identity escapes JS rejects under the `u` flag (`\_`, `\:`, `\'`...);
 *   - a `{` that is not a quantifier, a lone `]` or `}`.
 * Possessive quantifiers and atomic groups are treated as greedy / plain groups
 * (equivalent for every pattern the app uses; see port/stubs/validation.md).
 */

const cache = new Map<string, RegExp>();

export class PcreError extends Error {}

const SYNTAX = '^$\\.*+?()[]{}|/';

const POSIX: Record<string, string> = {
    alpha: 'A-Za-z',
    digit: '0-9',
    alnum: 'A-Za-z0-9',
    upper: 'A-Z',
    lower: 'a-z',
    space: '\\t-\\r ',
    blank: ' \\t',
    punct: '!-\\/:-@\\[-`{-~',
    xdigit: '0-9A-Fa-f',
    word: 'A-Za-z0-9_',
    cntrl: '\\x00-\\x1f\\x7f',
    print: ' -~',
    graph: '!-~',
};

const H_SPACE = '\\t \\u00a0\\u1680\\u180e\\u2000-\\u200a\\u202f\\u205f\\u3000';
const V_SPACE = '\\n-\\r\\u0085\\u2028\\u2029';

interface Flags {
    i: boolean;
    m: boolean;
    s: boolean;
    x: boolean;
    u: boolean;
    D: boolean;
    A: boolean;
}

/** Splits a PHP pattern string into body and flags. */
function split(pattern: string): { body: string; flags: string } {
    let p = pattern.replace(/^[\s]+/, '');
    if (p.length < 2) throw new PcreError(`preg_match(): Empty regular expression`);
    const open = p[0];
    if (/[A-Za-z0-9\\\s]/.test(open)) throw new PcreError('preg_match(): Delimiter must not be alphanumeric, backslash, or NUL');
    const pairs: Record<string, string> = { '(': ')', '[': ']', '{': '}', '<': '>' };
    const close = pairs[open] ?? open;
    let end = -1;
    if (close === open) {
        for (let i = 1; i < p.length; i++) {
            if (p[i] === '\\') {
                i++;
                continue;
            }
            if (p[i] === close) {
                end = i;
                break;
            }
        }
    } else {
        let depth = 1;
        for (let i = 1; i < p.length; i++) {
            if (p[i] === '\\') {
                i++;
                continue;
            }
            if (p[i] === open) depth++;
            else if (p[i] === close && --depth === 0) {
                end = i;
                break;
            }
        }
    }
    if (end === -1) throw new PcreError(`preg_match(): No ending delimiter '${close}' found`);
    p = p.slice(0, end + 1) + p.slice(end + 1).replace(/[\s]+$/, '');
    let body = p.slice(1, end);
    // An escaped delimiter is just the delimiter.
    if (close === open && !SYNTAX.includes(open)) body = body.split(`\\${open}`).join(open);
    return { body, flags: p.slice(end + 1) };
}

/** Compile a PHP regex into an equivalent JS RegExp (cached). */
export function pcre(pattern: string): RegExp {
    const hit = cache.get(pattern);
    if (hit) return hit;
    const { body, flags: rawFlags } = split(pattern);
    const flags: Flags = { i: false, m: false, s: false, x: false, u: false, D: false, A: false };
    for (const f of rawFlags) {
        if (f in flags) flags[f as keyof Flags] = true;
        else if (f === '\n' || f === ' ' || f === 'S') continue;
        else throw new PcreError(`preg_match(): Unknown modifier '${f}'`);
    }
    let source = translate(body, flags);
    if (flags.A) source = `^(?:${source})`;
    const jsFlags = (flags.i ? 'i' : '') + (flags.m ? 'm' : '') + 'u';
    let re: RegExp;
    try {
        re = new RegExp(source, jsFlags);
    } catch (e) {
        throw new PcreError(`preg_match(): Compilation failed: ${(e as Error).message}`);
    }
    if (cache.size >= 1000) cache.clear(); // people write patterns of their own (log skip rules)
    cache.set(pattern, re);
    return re;
}

/** preg_match($pattern, $subject) === 1. */
export function pregMatch(pattern: string, subject: string): boolean {
    const re = pcre(pattern);
    re.lastIndex = 0;
    return re.test(subject);
}

function escapeLiteral(ch: string, inClass: boolean): string {
    if (SYNTAX.includes(ch) || (inClass && ch === '-')) return `\\${ch}`;
    return ch;
}

function codePointEscape(cp: number): string {
    return `\\u{${cp.toString(16)}}`;
}

function translate(body: string, flags: Flags): string {
    let out = '';
    let i = 0;
    const n = body.length;
    let inClass = false;
    let classStart = false;
    // Where the open class's `[` is in `out`, whether it is negated, and the sets a negated
    // shorthand (\W, \S under /u) excludes: a JS class can't hold a complement, so the class
    // is rewritten when it closes.
    let classOpen = 0;
    let classNegated = false;
    let classComplements: string[] = [];
    let groupDepth = 0;
    const atStart = () => out === '';

    // Leading inline flags, e.g. (?i)
    const lead = /^\(\?([imsxU]+)\)/.exec(body);
    if (lead) {
        for (const f of lead[1]) if (f in flags) flags[f as keyof Flags] = true;
        i = lead[0].length;
    }

    const ucp = flags.u;
    const dot = flags.s ? '[\\s\\S]' : '[^\\n]';
    // JS ^ and $ (no m flag) are the input's start and end; lookarounds only where JS has no equivalent.
    // (Lookarounds with [\\s\\S] misbehave inside surrogate pairs under the u flag, so avoid them.)
    const end = flags.m ? '(?![\\s\\S])' : '$';
    const start = flags.m ? '(?<![\\s\\S])' : '^';
    const dollar = flags.m ? '(?=\\n|(?![\\s\\S]))' : flags.D ? '$' : '(?=\\n?$)';
    const caret = flags.m ? '(?<=^|\\n)' : '^';
    const space = ucp ? '\\t-\\r\\u0085\\p{Z}' : '\\t-\\r ';
    const digit = ucp ? '\\p{Nd}' : '0-9';
    const word = ucp ? '\\p{L}\\p{N}_\\p{Mn}\\p{Pc}' : 'A-Za-z0-9_';
    /** Records a negated shorthand in the open class; a `-` after it is a literal (as in PCRE). */
    const complementInClass = (set: string, at: number): number => {
        classComplements.push(set);
        if (body[at] === '-' && body[at + 1] !== ']') {
            out += '\\-';
            return at + 1;
        }
        return at;
    };

    while (i < n) {
        const ch = body[i];

        if (flags.x && !inClass) {
            if (/\s/.test(ch)) {
                i++;
                continue;
            }
            if (ch === '#') {
                while (i < n && body[i] !== '\n') i++;
                continue;
            }
        }

        if (ch === '\\') {
            const next = body[i + 1];
            if (next === undefined) throw new PcreError('preg_match(): Compilation failed: \\ at end of pattern');
            i += 2;
            switch (next) {
                case 'Q': {
                    const endQ = body.indexOf('\\E', i);
                    const lit = endQ === -1 ? body.slice(i) : body.slice(i, endQ);
                    out += [...lit].map((c) => escapeLiteral(c, inClass)).join('');
                    i = endQ === -1 ? n : endQ + 2;
                    break;
                }
                case 'E':
                    break;
                case 'A':
                case 'G':
                    out += start;
                    break;
                case 'z':
                    out += end;
                    break;
                case 'Z':
                    out += flags.m ? '(?=\\n?(?![\\s\\S]))' : '(?=\\n?$)';
                    break;
                case 'd':
                    out += inClass ? digit : `[${digit}]`;
                    break;
                case 'D':
                    out += inClass ? (ucp ? '\\P{Nd}' : '\\D') : `[^${digit}]`;
                    break;
                case 'w':
                    out += inClass ? word : `[${word}]`;
                    break;
                case 'W':
                    if (inClass && ucp) i = complementInClass(word, i);
                    else out += inClass ? '\\W' : `[^${word}]`;
                    break;
                case 's':
                    out += inClass ? space : `[${space}]`;
                    break;
                case 'S':
                    if (inClass && ucp) i = complementInClass(space, i);
                    else out += inClass ? '\\S' : `[^${space}]`;
                    break;
                case 'h':
                    out += inClass ? H_SPACE : `[${H_SPACE}]`;
                    break;
                case 'H':
                    out += `[^${H_SPACE}]`;
                    break;
                case 'v':
                    out += inClass ? V_SPACE : `[${V_SPACE}]`;
                    break;
                case 'V':
                    out += `[^${V_SPACE}]`;
                    break;
                case 'R':
                    out += `(?:\\r\\n|[${V_SPACE}])`;
                    break;
                case 'N':
                    out += '[^\\n]';
                    break;
                case 'b':
                case 'B':
                    out += inClass ? '\\x08' : `\\${next}`;
                    break;
                case 'n':
                case 'r':
                case 't':
                case 'f':
                    out += `\\${next}`;
                    break;
                case 'e':
                    out += '\\x1b';
                    break;
                case 'a':
                    out += '\\x07';
                    break;
                case 'x': {
                    if (body[i] === '{') {
                        const close = body.indexOf('}', i);
                        out += codePointEscape(parseInt(body.slice(i + 1, close), 16));
                        i = close + 1;
                    } else {
                        const m = /^[0-9A-Fa-f]{0,2}/.exec(body.slice(i))![0];
                        out += codePointEscape(m === '' ? 0 : parseInt(m, 16));
                        i += m.length;
                    }
                    break;
                }
                case 'c':
                    out += `\\c${body[i]}`;
                    i++;
                    break;
                case 'p':
                case 'P': {
                    let prop: string;
                    if (body[i] === '{') {
                        const close = body.indexOf('}', i);
                        prop = body.slice(i + 1, close);
                        i = close + 1;
                    } else {
                        prop = body[i];
                        i++;
                    }
                    let negate = next === 'P';
                    if (prop.startsWith('^')) {
                        negate = !negate;
                        prop = prop.slice(1);
                    }
                    if (prop === 'L&') prop = 'LC';
                    if (prop === 'Xan') out += negate ? '[^\\p{L}\\p{N}]' : inClass ? '\\p{L}\\p{N}' : '[\\p{L}\\p{N}]';
                    else out += `\\${negate ? 'P' : 'p'}{${prop}}`;
                    break;
                }
                case 'k': {
                    const m = /^[<{']([A-Za-z_]\w*)[>}']/.exec(body.slice(i))!;
                    out += `\\k<${m[1]}>`;
                    i += m[0].length;
                    break;
                }
                case 'g': {
                    const m = /^\{?(-?\d+)\}?/.exec(body.slice(i));
                    if (m) {
                        out += `\\${m[1]}`;
                        i += m[0].length;
                    }
                    break;
                }
                case '0': {
                    const m = /^[0-7]{0,2}/.exec(body.slice(i))![0];
                    out += codePointEscape(parseInt(`0${m}`, 8));
                    i += m.length;
                    break;
                }
                default: {
                    if (/[1-9]/.test(next)) {
                        if (inClass) {
                            const m = /^[0-7]{0,2}/.exec(body.slice(i))![0];
                            out += codePointEscape(parseInt(next + m, 8));
                            i += m.length;
                        } else {
                            out += `\\${next}`;
                        }
                    } else if (/[A-Za-z]/.test(next)) {
                        throw new PcreError(`preg_match(): Compilation failed: unrecognized character follows \\ (\\${next})`);
                    } else {
                        out += escapeLiteral(next, inClass);
                    }
                }
            }
            classStart = false;
            continue;
        }

        if (inClass) {
            if (ch === ']' && !classStart) {
                inClass = false;
                if (classComplements.length > 0) {
                    const inner = out.slice(classOpen + (classNegated ? 2 : 1));
                    const complements = classComplements.map((set) => `[^${set}]`);
                    out = out.slice(0, classOpen) + (classNegated
                        // Not in the class and not in any complement: in every set, outside the rest.
                        ? `(?:${classComplements.map((set) => `(?=[${set}])`).join('')}[^${inner}])`
                        : `(?:${(inner === '' ? complements : [`[${inner}]`, ...complements]).join('|')})`);
                    classComplements = [];
                } else out += ']';
                i++;
                continue;
            }
            if (ch === '[' && body[i + 1] === ':') {
                const close = body.indexOf(':]', i + 2);
                if (close !== -1) {
                    let name = body.slice(i + 2, close);
                    const negate = name.startsWith('^');
                    if (negate) name = name.slice(1);
                    const set = POSIX[name];
                    if (!set) throw new PcreError(`preg_match(): Compilation failed: unknown POSIX class name`);
                    if (negate) throw new PcreError('Negated POSIX classes are not supported');
                    out += set;
                    i = close + 2;
                    classStart = false;
                    continue;
                }
            }
            if (ch === ']' && classStart) {
                out += '\\]';
                i++;
                classStart = false;
                continue;
            }
            if (ch === '^' && classStart && out.endsWith('[')) {
                classNegated = true;
                out += '^';
                i++;
                continue; // classStart stays true: `[^]...]`
            }
            if (ch === '[' || ch === '/' || ch === '{' || ch === '}' || ch === '(' || ch === ')' || ch === '|') {
                out += `\\${ch}`;
                i++;
                classStart = false;
                continue;
            }
            out += ch;
            i++;
            classStart = false;
            continue;
        }

        switch (ch) {
            case '[':
                inClass = true;
                classStart = true;
                classOpen = out.length;
                classNegated = false;
                classComplements = [];
                out += '[';
                i++;
                continue;
            case '.':
                out += dot;
                i++;
                continue;
            case '$':
                out += dollar;
                i++;
                continue;
            case '^':
                out += caret;
                i++;
                continue;
            case '(': {
                const rest = body.slice(i);
                if (rest.startsWith('(?#')) {
                    const close = body.indexOf(')', i);
                    i = close + 1;
                    continue;
                }
                groupDepth++;
                if (rest.startsWith('(?P<')) {
                    out += '(?<';
                    i += 4;
                    continue;
                }
                if (rest.startsWith('(?>')) {
                    out += '(?:';
                    i += 3;
                    continue;
                }
                if (rest.startsWith("(?'")) {
                    const close = body.indexOf("'", i + 3);
                    out += `(?<${body.slice(i + 3, close)}>`;
                    i = close + 1;
                    continue;
                }
                const inline = /^\(\?([imsx]*)(?:-([imsx]*))?([:)])/.exec(rest);
                if (inline && (inline[1] || inline[2])) {
                    // Scoped modifiers: JS supports (?i:...) (ES2025); keep i/m/s, drop x.
                    const on = inline[1].replace(/x/g, '');
                    const off = (inline[2] ?? '').replace(/x/g, '');
                    if (inline[3] === ')') throw new PcreError('Inline flag changes mid-pattern are not supported');
                    out += on || off ? `(?${on}${off ? `-${off}` : ''}:` : '(?:';
                    i += inline[0].length;
                    continue;
                }
                out += '(';
                i++;
                continue;
            }
            case ')':
                groupDepth--;
                out += ')';
                i++;
                continue;
            case '{': {
                const q = /^\{(\d+)(,(\d*))?\}/.exec(body.slice(i));
                if (q && !atStart()) {
                    out += q[0];
                    i += q[0].length;
                    if (body[i] === '+') i++; // possessive
                    continue;
                }
                const q2 = /^\{,(\d+)\}/.exec(body.slice(i));
                if (q2 && !atStart()) {
                    out += `{0,${q2[1]}}`;
                    i += q2[0].length;
                    continue;
                }
                out += '\\{';
                i++;
                continue;
            }
            case '}':
                out += '\\}';
                i++;
                continue;
            case ']':
                out += '\\]';
                i++;
                continue;
            case '*':
            case '+':
            case '?':
                out += ch;
                i++;
                if (body[i] === '+') i++; // possessive -> greedy
                continue;
            case '/':
                out += '\\/';
                i++;
                continue;
            default:
                out += ch;
                i++;
        }
    }
    if (inClass) throw new PcreError('preg_match(): Compilation failed: missing terminating ] for character class');
    if (groupDepth !== 0) throw new PcreError('preg_match(): Compilation failed: missing closing parenthesis');
    return out;
}
