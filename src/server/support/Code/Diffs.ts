/**
 * App\Support\Code\Diffs (app/Support/Code/Diffs.php): line diffs for the code screens, in the
 * shape the diff view draws: a line number, a sign and the text. Numbers are the new file's,
 * except on removed lines, which keep the old file's.
 */
export interface DiffLine {
    no: number | null;
    sign: string;
    text: string;
}

const MAX_LINES = 400;

const isBlank = (line: string): boolean => line.trim() === '' || /^\s*#/.test(line);

const indent = (line: string): number => line.length - line.replace(/^ +/, '').length;

const item = (line: string): boolean => /^\s*-(\s|$)/.test(line);

function keyOf(line: string): string | null {
    const match = /^\s*("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#'"][^#]*?)\s*:(?:\s|$)/.exec(line);
    if (match === null) return null;
    const found = match[1];
    if (found[0] === '"') {
        try {
            const decoded: unknown = JSON.parse(found);
            return typeof decoded === 'string' ? decoded : found.slice(1, -1);
        } catch {
            return found.slice(1, -1);
        }
    }
    if (found[0] === "'") return found.slice(1, -1).replaceAll("''", "'");

    return found;
}

function end(lines: string[], at: number, to: number): number {
    const level = indent(lines[at]);
    const isItem = item(lines[at]);
    let i: number;
    for (i = at + 1; i < to; i++) {
        if (isBlank(lines[i])) continue;
        const next = indent(lines[i]);
        if (next > level || (next === level && !isItem && item(lines[i]))) continue;
        break;
    }
    while (i > at + 1 && isBlank(lines[i - 1])) i--;

    return i;
}

export const Diffs = {
    between(old: string[], oldStart: number, next: string[], newStart: number): DiffLine[] {
        old = old.slice(0, MAX_LINES);
        next = next.slice(0, MAX_LINES);
        const n = old.length;
        const m = next.length;
        const longest: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
        for (let i = n - 1; i >= 0; i--) {
            for (let j = m - 1; j >= 0; j--) {
                longest[i][j] = old[i] === next[j] ? longest[i + 1][j + 1] + 1 : Math.max(longest[i + 1][j], longest[i][j + 1]);
            }
        }

        const lines: DiffLine[] = [];
        let i = 0;
        let j = 0;
        while (i < n || j < m) {
            if (i < n && j < m && old[i] === next[j]) {
                lines.push({ no: newStart + j + 1, sign: ' ', text: next[j] });
                i++;
                j++;
            } else if (j >= m || (i < n && longest[i + 1][j] >= longest[i][j + 1])) {
                lines.push({ no: oldStart + i + 1, sign: '-', text: old[i] });
                i++;
            } else {
                lines.push({ no: newStart + j + 1, sign: '+', text: next[j] });
                j++;
            }
        }

        return lines;
    },

    /** GitHub's patch for one file, with a line for each hunk's header. */
    patch(patch: string): DiffLine[] {
        const lines: DiffLine[] = [];
        let old = 0;
        let next = 0;
        for (const line of patch.split('\n')) {
            if (lines.length >= MAX_LINES) break;
            const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
            if (hunk !== null) {
                old = Number(hunk[1]);
                next = Number(hunk[2]);
                lines.push({ no: null, sign: '@', text: line });
                continue;
            }
            if (line === '' || line[0] === '\\') continue;
            const text = line.slice(1);
            if (line[0] === '+') lines.push({ no: next++, sign: '+', text });
            else if (line[0] === '-') lines.push({ no: old++, sign: '-', text });
            else lines.push({ no: next++, sign: ' ', text });
            if (line[0] === ' ') old++;
        }

        return lines;
    },

    /**
     * Where a key, a key inside it, or the n-th item of a list sits in a YAML file, by its lines:
     * the first line and the lines that belong to it.
     */
    block(lines: string[], path: (string | number)[]): { start: number; lines: string[] } | null {
        let from = 0;
        let to = lines.length;
        let start: number | null = null;
        let last = to;
        for (const segment of path) {
            let level: number | null = null;
            let count = 0;
            start = null;
            for (let i = from; i < to; i++) {
                if (isBlank(lines[i])) continue;
                const depth = indent(lines[i]);
                const isItem = item(lines[i]);
                if (typeof segment === 'number' && !isItem) continue;
                level ??= depth;
                if (depth !== level || (typeof segment !== 'number' && isItem)) continue;
                if (typeof segment === 'number' ? count++ === segment : keyOf(lines[i]) === segment) {
                    start = i;
                    break;
                }
            }
            if (start === null) return null;
            last = end(lines, start, to);
            from = start + 1;
            to = last;
        }

        return start === null ? null : { start, lines: lines.slice(start, last) };
    },
};
