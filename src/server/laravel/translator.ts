/**
 * Illuminate\Translation\Translator: `__()`, `trans()`, `trans_choice()`.
 *
 *   __('Machines')                                   // JSON line (lang/de.json), English is the key
 *   __('validation.required', { attribute: 'name' }) // PHP group line (src/server/lang/<locale>/validation.json)
 *   transChoice('{0} none|[1,19] some|[20,*] many', 5)
 *   withLocale('de', () => __('Saved.'))
 *
 * Lookup order is Laravel's: the requested locale's JSON lines first (no
 * fallback), then the group file for the locale and then the fallback locale,
 * else the key itself. Replacements use `strtr` (longest placeholder first) with
 * `:name`, `:Name` and `:NAME` forms.
 *
 * JSON lines are read lazily from the repo's `lang/*.json` (see langPath()).
 * The PHP groups (framework `lang/en/*.php` overlaid by the app's
 * `lang/<locale>/*.php`) were converted once by
 * port/scripts/fixtures/validation/lang.php into src/server/lang/.
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '@/server/laravel/config';
import { basePath } from '@/server/laravel/paths';
import { setCarbonLocaleResolver } from '@/server/laravel/carbon';
import { scoped, setScoped } from '@/server/context';
import { groups, type LangLines } from '@/server/lang';
import { currentExtensions } from '@/server/support/Extensions/bridge';
import { isNumeric, looseEquals, phpString, phpTrim, strtr, ucfirst, upper } from '@/server/laravel/validation/support';

export type ReplaceValue = string | number | boolean | null | undefined | { toString(): string } | ((inner: string) => string);
export type Replace = Record<string, ReplaceValue>;
/** A translation: a line, or a (nested) group array such as `validation.attributes`. */
export type Translation = string | LangLines;

type Lines = Record<string, unknown>;

interface TranslatorState {
    json: Map<string, Lines>;
    loaded: Map<string, Lines>;
    langPath: string | null;
    locale: string | null;
}

const globalKey = Symbol.for('serveros.translator');
const g = globalThis as unknown as Record<symbol, TranslatorState>;
const state: TranslatorState = (g[globalKey] ??= { json: new Map(), loaded: new Map(), langPath: null, locale: null });

/** The repo's `lang/` directory (LANG_PATH overrides it; else lang/ under the app root). */
export function langPath(): string {
    if (state.langPath) return state.langPath;
    const fromEnv = process.env.LANG_PATH;
    if (fromEnv && fs.existsSync(path.join(fromEnv, 'de.json'))) return (state.langPath = fromEnv);
    return (state.langPath = basePath('lang'));
}

/** Point the translator at another lang directory (tests). Clears caches. */
export function setLangPath(dir: string | null): void {
    state.langPath = dir;
    flushTranslations();
}

/** Drops cached JSON lines and loaded groups (and lines added with addLines). */
export function flushTranslations(): void {
    state.json.clear();
    state.loaded.clear();
}

function isUnsafeSegment(value: string, allowSlashes = false): boolean {
    return value === '' || value.includes('..') || value.includes('\\') || value.includes('\0') || (!allowSlashes && value.includes('/'));
}

/** The JSON dictionary for a locale (`lang/<locale>.json`), English text => translation. */
export function jsonLines(locale: string): Record<string, string> {
    if (isUnsafeSegment(locale)) return {};
    const cached = state.json.get(locale);
    if (cached) return cached as Record<string, string>;
    const file = path.join(langPath(), `${locale}.json`);
    let lines: Lines = {};
    if (fs.existsSync(file)) {
        const raw = fs.readFileSync(file, 'utf8');
        try {
            lines = JSON.parse(raw) as Lines;
        } catch {
            throw new Error(`Translation file [${file}] contains an invalid JSON structure.`);
        }
        if (lines === null || typeof lines !== 'object') throw new Error(`Translation file [${file}] contains an invalid JSON structure.`);
    }
    state.json.set(locale, lines);
    return lines as Record<string, string>;
}

function loadGroup(group: string, locale: string): Lines {
    const key = `${group}\u0000${locale}`;
    const cached = state.loaded.get(key);
    if (cached) return cached;
    let lines: Lines = {};
    if (!isUnsafeSegment(locale) && !isUnsafeSegment(group, true)) {
        const found = groups[locale]?.[group];
        if (found && !Array.isArray(found)) lines = structuredClone(found) as Lines;
    }
    state.loaded.set(key, lines);
    return lines;
}

/** Lang::addLines(['group.key' => 'line'], $locale). */
export function addLines(lines: Record<string, string>, locale: string): void {
    for (const [k, v] of Object.entries(lines)) {
        const dot = k.indexOf('.');
        if (dot === -1) continue;
        const group = k.slice(0, dot);
        const item = k.slice(dot + 1);
        const cacheKey = `${group}\u0000${locale}`;
        const target = state.loaded.get(cacheKey) ?? {};
        state.loaded.set(cacheKey, target);
        let cur = target;
        const parts = item.split('.');
        while (parts.length > 1) {
            const p = parts.shift()!;
            if (typeof cur[p] !== 'object' || cur[p] === null) cur[p] = {};
            cur = cur[p] as Lines;
        }
        cur[parts[0]] = v;
    }
}

// --- locale -----------------------------------------------------------------

/** app()->getLocale(): the request's locale, else config('app.locale'). */
export function getLocale(): string {
    return scoped<string>('locale') ?? state.locale ?? config<string>('app.locale', 'en') ?? 'en';
}

/** app()->setLocale(): for the current request scope (or the process, outside one). */
export function setLocale(locale: string): void {
    if (['/', '\\', '..', '\0'].some((c) => locale.includes(c))) throw new Error('Invalid characters present in locale.');
    setScoped('locale', locale);
}

// Carbon follows the app locale, as Laravel's LocaleUpdated listener sets it.
setCarbonLocaleResolver(() => getLocale());

export function getFallbackLocale(): string {
    return config<string>('app.fallback_locale', 'en') ?? 'en';
}

/** Run `fn` with another locale, then restore the previous one (Localizable::withLocale). */
export function withLocale<T>(locale: string | null | undefined, fn: () => T): T {
    if (!locale) return fn();
    const previous = scoped<string>('locale');
    setLocale(locale);
    const restore = () => setScoped('locale', previous ?? (config<string>('app.locale', 'en') ?? 'en'));
    let result: T;
    try {
        result = fn();
    } catch (e) {
        restore();
        throw e;
    }
    if (result instanceof Promise) {
        return result.finally(restore) as T;
    }
    restore();
    return result;
}

// --- lookup -----------------------------------------------------------------

function parseKey(key: string): [string, string | null] {
    const dot = key.indexOf('.');
    if (dot === -1) return [key, null];
    return [key.slice(0, dot), key.slice(dot + 1)];
}

function arrGetLines(lines: Lines, item: string | null): unknown {
    if (item === null) return lines;
    if (Object.prototype.hasOwnProperty.call(lines, item)) return lines[item];
    if (!item.includes('.')) return undefined;
    let cur: unknown = lines;
    for (const segment of item.split('.')) {
        if (cur !== null && typeof cur === 'object' && Object.prototype.hasOwnProperty.call(cur, segment)) cur = (cur as Lines)[segment];
        else return undefined;
    }
    return cur;
}

function replaceDeep(value: unknown, replace: Replace): unknown {
    if (typeof value === 'string') return makeReplacements(value, replace);
    if (Array.isArray(value)) return value.map((v) => replaceDeep(v, replace));
    if (value !== null && typeof value === 'object') {
        const out: Lines = {};
        for (const [k, v] of Object.entries(value)) out[k] = replaceDeep(v, replace);
        return out;
    }
    return value;
}

function getLine(group: string, locale: string, item: string | null, replace: Replace): Translation | null {
    const line = arrGetLines(loadGroup(group, locale), item);
    if (typeof line === 'string') return makeReplacements(line, replace);
    if (line !== null && typeof line === 'object' && (Array.isArray(line) ? line.length > 0 : Object.keys(line).length > 0)) {
        return replaceDeep(line, replace) as LangLines;
    }
    return null;
}

/** Translator::makeReplacements. */
export function makeReplacements(line: string, replace: Replace = {}): string {
    const keys = Object.keys(replace);
    if (keys.length === 0) return line;
    const pairs: Record<string, string> = {};
    let out = line;
    for (const key of keys) {
        const raw = replace[key];
        if (typeof raw === 'function') {
            const re = new RegExp(`<${key}>(.*?)</${key}>`, 'g');
            out = out.replace(re, (_m, inner: string) => (raw as (inner: string) => string)(inner));
            continue;
        }
        let value: string;
        if (raw !== null && typeof raw === 'object' && 'value' in raw) value = phpString((raw as { value: unknown }).value);
        else value = raw === null || raw === undefined ? '' : typeof raw === 'object' ? String(raw) : phpString(raw);
        pairs[`:${ucfirst(key)}`] = ucfirst(value);
        pairs[`:${upper(key)}`] = upper(value);
        pairs[`:${key}`] = value;
    }
    return strtr(out, pairs);
}

/**
 * A JSON line: the panel's `lang/<locale>.json`, else a package's (Extensions::addJsonTranslations,
 * Laravel's loadJsonTranslationsFrom), so the panel's line wins.
 */
function jsonLine(key: string, locale: string): string | null {
    const own = jsonLines(locale);
    if (Object.prototype.hasOwnProperty.call(own, key) && own[key] !== null) return own[key];
    const packaged = currentExtensions()?.jsonTranslations(locale);
    if (packaged && Object.prototype.hasOwnProperty.call(packaged, key) && typeof packaged[key] === 'string') return packaged[key];
    return null;
}

/** Translator::get(): a line, or a group array (e.g. `validation.attributes`). */
export function get(key: string, replace: Replace = {}, locale?: string | null, fallback = true): Translation {
    const loc = locale || getLocale();
    const line: Translation | null = jsonLine(key, loc);
    if (line === null) {
        const [group, item] = parseKey(key);
        const locales = fallback ? [...new Set([loc, getFallbackLocale()].filter((l) => l))] : [loc];
        for (const l of locales) {
            const found = getLine(group, l, item, replace);
            if (found !== null) return found;
        }
    }
    // `$line ?: $key`: an empty JSON line falls back to the key.
    const result = line || key;
    return typeof result === 'string' ? makeReplacements(result, replace) : result;
}

/** Translator::has(). */
export function has(key: string, locale?: string | null, fallback = true): boolean {
    const loc = locale || getLocale();
    const line = get(key, {}, loc, fallback);
    if (jsonLine(key, loc) !== null) return true;
    return line !== key;
}

export function hasForLocale(key: string, locale?: string | null): boolean {
    return has(key, locale, false);
}

/** `__()` / `trans()`: the line as a string (group arrays are returned as-is by `get`). */
export function __(key: string, replace: Replace = {}, locale?: string | null): string {
    return get(key, replace, locale) as string;
}

export const trans = __;

/** trans_choice(). `count` may be a number or anything countable. */
export function transChoice(key: string, count: number | unknown[] | Record<string, unknown>, replace: Replace = {}, locale?: string | null): string {
    const loc = locale || getLocale();
    const chosenLocale = hasForLocale(key, loc) ? loc : getFallbackLocale();
    const line = get(key, {}, chosenLocale);
    const number = Array.isArray(count) ? count.length : typeof count === 'object' && count !== null ? Object.keys(count).length : count;
    const withCount: Replace = { ...replace };
    if (!('count' in withCount)) withCount.count = number;
    return makeReplacements(chooseMessage(typeof line === 'string' ? line : key, number, chosenLocale), withCount);
}

export const trans_choice = transChoice;

// --- MessageSelector ---------------------------------------------------------

function phpCompareNumberString(n: number, s: string): number {
    if (isNumeric(s)) {
        const v = Number(phpTrim(s, ' \t\n\r\v\f'));
        return n === v ? 0 : n < v ? -1 : 1;
    }
    const a = phpString(n);
    return a === s ? 0 : a < s ? -1 : 1;
}

function extractFromString(part: string, number: number): string | null {
    const m = /^\s*[{[]\s*([-?\d|*,.*]*)\s*[}\]]([\s\S]*)/.exec(part);
    if (!m) return null;
    const condition = m[1];
    const value = m[2];
    if (condition.includes(',')) {
        const comma = condition.indexOf(',');
        const from = condition.slice(0, comma);
        const to = condition.slice(comma + 1);
        if (to === '*' && phpCompareNumberString(number, from) >= 0) return value;
        else if (from === '*' && phpCompareNumberString(number, to) <= 0) return value;
        else if (phpCompareNumberString(number, from) >= 0 && phpCompareNumberString(number, to) <= 0) return value;
    }
    return looseEquals(condition, number) ? value : null;
}

/** MessageSelector::choose. */
export function chooseMessage(line: string, number: number, locale: string): string {
    const segments = line.split('|');
    for (const part of segments) {
        const value = extractFromString(part, number);
        if (value !== null) return phpTrim(value, ' \t\n\r\0\x0B');
    }
    const stripped = segments.map((part) => part.replace(/^\s*[{[]\s*[-?\d|*,.*]*\s*[}\]]/, ''));
    const index = getPluralIndex(locale, number);
    if (stripped.length === 1 || stripped[index] === undefined) return stripped[0];
    return stripped[index];
}

type PluralRule = (n: number) => number;
const t = Math.trunc;

const PLURAL_RULES: [string, PluralRule][] = [
    ['az az_AZ bo bo_CN bo_IN dz dz_BT id id_ID ja ja_JP jv ka ka_GE km km_KH kn kn_IN ko ko_KR ms ms_MY th th_TH tr tr_CY tr_TR vi vi_VN zh zh_CN zh_HK zh_SG zh_TW', () => 0],
    [
        'af af_ZA bn bn_BD bn_IN bg bg_BG ca ca_AD ca_ES ca_FR ca_IT da da_DK de de_AT de_BE de_CH de_DE de_LI de_LU el el_CY el_GR en en_AG en_AU en_BW en_CA en_DK en_GB en_HK en_IE en_IN en_NG en_NZ en_PH en_SG en_US en_ZA en_ZM en_ZW eo eo_US es es_AR es_BO es_CL es_CO es_CR es_CU es_DO es_EC es_ES es_GT es_HN es_MX es_NI es_PA es_PE es_PR es_PY es_SV es_US es_UY es_VE et et_EE eu eu_ES eu_FR fa fa_IR fi fi_FI fo fo_FO fur fur_IT fy fy_DE fy_NL gl gl_ES gu gu_IN ha ha_NG he he_IL hu hu_HU is is_IS it it_CH it_IT ku ku_TR lb lb_LU ml ml_IN mn mn_MN mr mr_IN nah nb nb_NO ne ne_NP nl nl_AW nl_BE nl_NL nn nn_NO no om om_ET om_KE or or_IN pa pa_IN pa_PK pap pap_AN pap_AW pap_CW ps ps_AF pt pt_BR pt_PT so so_DJ so_ET so_KE so_SO sq sq_AL sq_MK sv sv_FI sv_SE sw sw_KE sw_TZ ta ta_IN ta_LK te te_IN tk tk_TM ur ur_IN ur_PK zu zu_ZA',
        (n) => (n === 1 ? 0 : 1),
    ],
    ['am am_ET bh fil fil_PH fr fr_BE fr_CA fr_CH fr_FR fr_LU gun hi hi_IN hy hy_AM ln ln_CD mg mg_MG nso nso_ZA ti ti_ER ti_ET wa wa_BE xbr', (n) => (n === 0 || n === 1 ? 0 : 1)],
    [
        'be be_BY bs bs_BA hr hr_HR ru ru_RU ru_UA sr sr_ME sr_RS uk uk_UA',
        (n) => (t(n) % 10 === 1 && t(n) % 100 !== 11 ? 0 : t(n) % 10 >= 2 && t(n) % 10 <= 4 && (t(n) % 100 < 10 || t(n) % 100 >= 20) ? 1 : 2),
    ],
    ['cs cs_CZ sk sk_SK', (n) => (n === 1 ? 0 : n >= 2 && n <= 4 ? 1 : 2)],
    ['ga ga_IE', (n) => (n === 1 ? 0 : n === 2 ? 1 : 2)],
    ['lt lt_LT', (n) => (t(n) % 10 === 1 && t(n) % 100 !== 11 ? 0 : t(n) % 10 >= 2 && (t(n) % 100 < 10 || t(n) % 100 >= 20) ? 1 : 2)],
    ['sl sl_SI', (n) => (t(n) % 100 === 1 ? 0 : t(n) % 100 === 2 ? 1 : t(n) % 100 === 3 || t(n) % 100 === 4 ? 2 : 3)],
    ['mk mk_MK', (n) => (t(n) % 10 === 1 ? 0 : 1)],
    ['mt mt_MT', (n) => (n === 1 ? 0 : n === 0 || (t(n) % 100 > 1 && t(n) % 100 < 11) ? 1 : t(n) % 100 > 10 && t(n) % 100 < 20 ? 2 : 3)],
    ['lv lv_LV', (n) => (n === 0 ? 0 : t(n) % 10 === 1 && t(n) % 100 !== 11 ? 1 : 2)],
    ['pl pl_PL', (n) => (n === 1 ? 0 : t(n) % 10 >= 2 && t(n) % 10 <= 4 && (t(n) % 100 < 12 || t(n) % 100 > 14) ? 1 : 2)],
    ['cy cy_GB', (n) => (n === 1 ? 0 : n === 2 ? 1 : n === 8 || n === 11 ? 2 : 3)],
    ['ro ro_RO', (n) => (n === 1 ? 0 : n === 0 || (t(n) % 100 > 0 && t(n) % 100 < 20) ? 1 : 2)],
    [
        'ar ar_AE ar_BH ar_DZ ar_EG ar_IN ar_IQ ar_JO ar_KW ar_LB ar_LY ar_MA ar_OM ar_QA ar_SA ar_SD ar_SS ar_SY ar_TN ar_YE',
        (n) => (n === 0 ? 0 : n === 1 ? 1 : n === 2 ? 2 : t(n) % 100 >= 3 && t(n) % 100 <= 10 ? 3 : t(n) % 100 >= 11 && t(n) % 100 <= 99 ? 4 : 5),
    ],
];

const PLURAL_BY_LOCALE = new Map<string, PluralRule>();
for (const [locales, rule] of PLURAL_RULES) for (const l of locales.split(' ')) PLURAL_BY_LOCALE.set(l, rule);

/**
 * MessageSelector::getPluralIndex. The locale is matched as given, so 'zh-CN'
 * (hyphen) falls to the default 0, exactly like Laravel.
 */
export function getPluralIndex(locale: string, number: number): number {
    const rule = PLURAL_BY_LOCALE.get(locale);
    return rule ? rule(Math.abs(number)) : 0;
}

/** The Translator as an object, for code that wants `app('translator')`. */
export const Lang = {
    get,
    has,
    hasForLocale,
    choice: transChoice,
    addLines,
    getLocale,
    setLocale,
    getFallback: getFallbackLocale,
    jsonLines,
};
