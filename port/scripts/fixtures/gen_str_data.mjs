// Writes next/src/server/laravel/data/strData.ts from the oracle's tables:
//   port/oracle/run.sh php port/scripts/fixtures/gen_str_data.php > /tmp/strdata.json
//   node port/scripts/fixtures/gen_str_data.mjs /tmp/strdata.json
import fs from 'node:fs';
import path from 'node:path';

const d = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const c = (name, type, value) => `export const ${name}: ${type} = ${JSON.stringify(value)};\n`;
const out =
    `/**
 * Generated from the PHP oracle by port/scripts/fixtures/gen_str_data.php + gen_str_data.mjs (do not edit):
 *   - ASCII_EN: voku/portable-ascii's replacement map for language 'en' (Str::ascii, Str::slug).
 *   - TRANSLIT_BANKS: its per-code-point tables (Str::transliterate) for the embedded banks only.
 *   - MSWORD / WHITESPACE / BIDI: the tables normalize_msword / normalize_whitespace use.
 *   - HTML_ENTITIES: get_html_translation_table(HTML_ENTITIES, ENT_QUOTES | ENT_SUBSTITUTE | ENT_HTML401).
 */
` +
    c('ASCII_EN', 'Record<string, string>', d.ascii_en) +
    c('UNKNOWN_TRANSLITERATION_MARKERS', 'string[]', d.unknown_markers) +
    '/** bank (code point >> 8, 3 hex digits) -> index (code point & 255) -> replacement. */\n' +
    c('TRANSLIT_BANKS', 'Record<string, Record<string, string>>', d.translit_banks) +
    c('MSWORD', 'Record<string, string>', d.msword) +
    c('WHITESPACE', 'string[]', d.whitespace) +
    c('BIDI', 'string[]', d.bidi) +
    c('HTML_ENTITIES', 'Record<string, string>', d.htmlentities);
const target = path.resolve(import.meta.dirname, '../../../next/src/server/laravel/data/strData.ts');
fs.writeFileSync(target, out);
