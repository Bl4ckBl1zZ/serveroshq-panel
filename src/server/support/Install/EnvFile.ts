/**
 * App\Support\Install\EnvFile (app/Support/Install/EnvFile.php): reads and changes the panel's
 * .env, one setting at a time, keeping every other line as it is. Written atomically and for its
 * owner only (0600).
 *
 * Where it is: `environmentFilePath()` (app()->environmentFilePath()), the repo's .env unless a
 * test or the boot code points it elsewhere with `setEnvironmentFile()`.
 *
 * The environment (Env::getRepository()): PHP reads .env again on every request; this process
 * reads it once at boot. What the installer writes is kept as a layer over process.env, so the
 * panel sees its own settings as if it had read the file again.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app } from '@/server/laravel/container';
import { basePath } from '@/server/laravel/paths';
import { RuntimeException } from '@/server/support/daemon/RuntimeException';

const PATH_KEY = 'path.env';
const WRITTEN_KEY = 'install.env.written';

/** app()->environmentFilePath(). */
export function environmentFilePath(): string {
    return app.make<string>(PATH_KEY, () => process.env.APP_ENV_FILE || basePath('.env'));
}

/** app()->useEnvironmentPath($dir) + loadEnvironmentFrom($file). */
export function setEnvironmentFile(file: string): void {
    app.instance(PATH_KEY, file);
}

/** What this process has written to .env since it booted. */
function written(): Map<string, string> {
    return app.make(WRITTEN_KEY, () => new Map<string, string>());
}

/** Env::getRepository()->get($key). */
export function environmentValue(key: string): string | null {
    const ours = written();
    if (ours.has(key)) return ours.get(key)!;
    const value = process.env[key];

    return value === undefined ? null : value;
}

/** phpdotenv's escapes inside double quotes. */
const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', f: '\f', v: '\v', '"': '"', '\\': '\\', $: '$' };

/**
 * Dotenv::parse(): the settings in a .env file. Comments and blank lines are skipped, an optional
 * `export ` is allowed, single quotes are literal, double quotes take escapes and `${NAME}`, and a
 * later line wins. Values over several lines in quotes are read whole.
 */
export function parseEnv(source: string): Record<string, string | null> {
    const out: Record<string, string | null> = {};
    const resolve = (name: string) => out[name] ?? '';
    const text = source.replace(/\r\n?/g, '\n');
    let i = 0;
    const n = text.length;

    while (i < n) {
        // One entry: skip blank lines and comments.
        const lineEnd = text.indexOf('\n', i) === -1 ? n : text.indexOf('\n', i);
        const line = text.slice(i, lineEnd);
        const head = /^\s*(?:export\s+)?([A-Za-z0-9_.]+)\s*=\s*/.exec(line);
        if (line.trim() === '' || line.trimStart().startsWith('#') || head === null) {
            if (line.trim() !== '' && !line.trimStart().startsWith('#')) throw new Error(`Failed to parse dotenv line: ${line}`);
            i = lineEnd + 1;
            continue;
        }
        const key = head[1]!;
        let j = i + head[0].length;
        let value = '';

        if (text[j] === "'") {
            const end = text.indexOf("'", j + 1);
            if (end === -1) throw new Error(`Unterminated single quote for ${key}`);
            value = text.slice(j + 1, end);
            j = end + 1;
        } else if (text[j] === '"') {
            j++;
            let done = false;
            while (j < n) {
                const c = text[j]!;
                if (c === '\\' && j + 1 < n) {
                    const next = text[j + 1]!;
                    value += ESCAPES[next] ?? '\\' + next;
                    j += 2;
                    continue;
                }
                if (c === '"') {
                    done = true;
                    j++;
                    break;
                }
                if (c === '$' && text[j + 1] === '{') {
                    const close = text.indexOf('}', j + 2);
                    if (close !== -1) {
                        value += resolve(text.slice(j + 2, close));
                        j = close + 1;
                        continue;
                    }
                }
                value += c;
                j++;
            }
            if (!done) throw new Error(`Unterminated double quote for ${key}`);
        } else {
            const end = text.indexOf('\n', j) === -1 ? n : text.indexOf('\n', j);
            value = text
                .slice(j, end)
                .replace(/\s+#.*$/, '')
                .trim()
                .replace(/\$\{([A-Za-z0-9_.]+)\}/g, (_, name: string) => resolve(name));
            j = end;
        }

        out[key] = value;
        const next = text.indexOf('\n', j);
        i = next === -1 ? n : next + 1;
    }

    return out;
}

const isFile = (p: string): boolean => {
    try {
        return fs.statSync(p).isFile();
    } catch {
        return false;
    }
};

const isDir = (p: string): boolean => {
    try {
        return fs.statSync(p).isDirectory();
    } catch {
        return false;
    }
};

const writable = (p: string): boolean => {
    try {
        fs.accessSync(p, fs.constants.W_OK);
        return true;
    } catch {
        return false;
    }
};

export class EnvFile {
    static phpClass = 'App\\Support\\Install\\EnvFile';

    constructor(private readonly filePath: string | null = null) {}

    path(): string {
        let p = this.filePath ?? environmentFilePath();
        try {
            if (fs.lstatSync(p).isSymbolicLink()) {
                const target = fs.readlinkSync(p);
                p = target.startsWith('/') ? target : path.dirname(p) + '/' + target;
            }
        } catch {
            // not there yet
        }

        return p;
    }

    writable(): boolean {
        const p = this.path();

        return isFile(p) ? writable(p) : isDir(path.dirname(p)) && writable(path.dirname(p));
    }

    values(): Record<string, string | null> {
        const p = this.path();
        if (!isFile(p)) return {};
        try {
            return parseEnv(fs.readFileSync(p, 'utf8'));
        } catch {
            return {};
        }
    }

    get(key: string): string | null {
        return this.values()[key] ?? null;
    }

    managedElsewhere(key: string): boolean {
        const environment = environmentValue(key);
        if (environment === null) return false;
        const values = this.values();

        return !(key in values) || String(values[key] ?? '') !== environment;
    }

    set(values: Record<string, string | null>): void {
        const p = this.path();
        let lines = isFile(p) ? fs.readFileSync(p, 'utf8').split(/\r\n|\n|\r/) : [];
        if (lines.length > 0 && lines[lines.length - 1] === '') lines = lines.slice(0, -1);

        const added: string[] = [];
        for (const [key, value] of Object.entries(values)) {
            if (!/^[A-Z][A-Z0-9_]*$/.test(key)) throw new RuntimeException(`${key} isn't a setting name.`);
            const line = key + '=' + EnvFile.quote(value ?? '');
            const pattern = new RegExp('^\\s*(export\\s+)?' + key + '\\s*=');

            let found: number | null = null;
            lines.forEach((existing, index) => {
                if (pattern.test(existing)) found = index;
            });

            if (found === null) {
                added.push(line);
            } else {
                lines[found] = line;
            }
        }

        if (added.length > 0) {
            if (lines.length > 0 && lines[lines.length - 1]!.trim() !== '') lines.push('');
            lines.push(...added);
        }

        this.write(lines.join('\n') + '\n');
        for (const [key, value] of Object.entries(values)) written().set(key, value ?? '');
    }

    static quote(value: string): string {
        if (/[\r\n\0]/.test(value)) throw new RuntimeException("A setting can't have a line break in it.");
        if (value === '' || /^[A-Za-z0-9_./:@+,-]+$/.test(value)) return value;
        if (!value.includes("'")) return "'" + value + "'";

        // Escape only what a double-quoted value needs, so the boot loader (laravel/env.ts) reads it back:
        // a lone `$` is literal, only `${` would be read as a variable.
        return '"' + value.replace(/\\|"|\$(?=\{)/g, (c) => '\\' + c) + '"';
    }

    private write(contents: string): void {
        const p = this.path();
        const directory = path.dirname(p);

        if (isDir(directory) && writable(directory) && this.ours(p)) {
            const temporary = path.join(directory, '.env.' + crypto.randomBytes(6).toString('hex'));
            try {
                fs.writeFileSync(temporary, contents, { mode: 0o600 });
                fs.chmodSync(temporary, 0o600);
                fs.renameSync(temporary, p);
                try {
                    fs.chmodSync(p, 0o600);
                } catch {
                    // @chmod
                }
                return;
            } catch {
                fs.rmSync(temporary, { force: true });
            }
        }

        const fresh = !isFile(p);
        try {
            fs.writeFileSync(p, contents);
        } catch {
            throw new RuntimeException(`Couldn't write ${p}.`);
        }
        if (fresh) {
            try {
                fs.chmodSync(p, 0o600);
            } catch {
                // @chmod
            }
        }
    }

    private ours(p: string): boolean {
        if (!isFile(p) || typeof process.geteuid !== 'function') return true;
        try {
            return fs.statSync(p).uid === process.geteuid();
        } catch {
            return true;
        }
    }
}
