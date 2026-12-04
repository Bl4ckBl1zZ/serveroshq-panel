/**
 * Keeps the translation files (lang/*.json) in one order, so two pull requests
 * that each add strings rarely touch the same lines.
 *
 *   npm run lang:sort    Put every file in order.
 *   npm run lang:check   Say which files are out of order (exit 1).
 *   npm run lang:merge   Mid-merge, settle conflicts in these files: both sides'
 *                        strings are kept, and where the two disagree about one,
 *                        yours wins.
 *
 * The order is plain byte order of the English key, the same on every machine
 * and in every locale (src/server/lang/langFiles.ts).
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { langDecode, langEncode, langFiles, langSorted, langUnsorted, type LangEntries, type LangValue } from '../src/server/lang/langFiles';

const root = path.resolve(import.meta.dirname, '..');
const command = process.argv[2] ?? 'check';
const rel = (file: string) => `lang/${path.basename(file)}`;

/** array_replace: later sides win, keys keep the place they first had. */
function replace(...sides: LangEntries[]): LangEntries {
    const merged = new Map<string, LangValue>();
    for (const side of sides) for (const [key, value] of side) merged.set(key, value);
    return [...merged];
}

/** `git show :<stage>:<path>`, or null when that stage doesn't exist (the file isn't in conflict). */
function stage(n: number, file: string): string | null {
    try {
        const out = execFileSync('git', ['show', `:${n}:${file}`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 });
        return out === '' ? null : out;
    } catch {
        return null;
    }
}

if (command === 'sort') {
    for (const file of langUnsorted(root)) {
        fs.writeFileSync(file, langEncode(langSorted(langDecode(fs.readFileSync(file, 'utf8')))));
        console.log(`Sorted ${rel(file)}`);
    }
} else if (command === 'check') {
    const unsorted = langUnsorted(root);
    for (const file of unsorted) console.log(`${rel(file)} is out of order.`);
    if (unsorted.length > 0) {
        console.log('Run: npm run lang:sort');
        process.exit(1);
    }
} else if (command === 'merge') {
    let settled = 0;
    for (const file of langFiles(root)) {
        // Stage 2 is your side of the merge, stage 3 the side coming in. Neither exists unless the file conflicts.
        const theirs = stage(3, rel(file));
        const ours = stage(2, rel(file));
        if (theirs === null || ours === null) continue;
        fs.writeFileSync(file, langEncode(langSorted(replace(langDecode(theirs), langDecode(ours)))));
        execFileSync('git', ['add', rel(file)], { cwd: root, stdio: 'inherit' });
        console.log(`Settled ${rel(file)}`);
        settled++;
    }
    if (settled === 0) console.log('No translation file is in conflict.');
} else {
    console.error('Usage: npm run lang:sort | lang:check | lang:merge');
    process.exit(2);
}
