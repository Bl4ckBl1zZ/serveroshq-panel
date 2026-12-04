/**
 * App\Support\Install\SetupCode (app/Support/Install/SetupCode.php): the one-time code
 * a self-hosted install prints, which the first person to open the installer types in.
 * Kept in `<install path>/setup-code.json` as a bcrypt hash plus the code encrypted
 * with APP_KEY (encryptString), so PHP and this port read each other's file.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { now } from '@/server/laravel/clock';
import { config } from '@/server/laravel/config';
import { decryptString, encryptString } from '@/server/laravel/encrypter';
import { Hash } from '@/server/laravel/hash';
import { sha256 } from '@/server/laravel/hmac';
import { storagePath } from '@/server/laravel/paths';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const LENGTH = 12;

export class SetupCode {
    static phpClass = 'App\\Support\\Install\\SetupCode';

    constructor(private readonly filePath: string | null = null) {}

    path(): string {
        return this.filePath ?? SetupCode.directory() + '/setup-code.json';
    }

    static directory(): string {
        const directory = config<unknown>('serveros.install.path');
        return typeof directory === 'string' && directory !== '' ? directory.replace(/\/+$/, '') : storagePath('app/private/install');
    }

    pending(): boolean {
        return this.stored() !== null;
    }

    async current(): Promise<string> {
        const stored = this.stored();
        if (stored !== null) {
            try {
                const code = decryptString(stored.code);
                if (await Hash.check(SetupCode.normalize(code), stored.hash)) return SetupCode.format(code);
            } catch {
                // fall through to a new code
            }
        }

        return this.regenerate();
    }

    async regenerate(): Promise<string> {
        let code = '';
        for (let i = 0; i < LENGTH; i++) code += ALPHABET[crypto.randomInt(0, ALPHABET.length)];

        const directory = path.dirname(this.path());
        if (!fs.existsSync(directory)) {
            try {
                fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
            } catch {
                // @mkdir
            }
        }
        const contents = JSON.stringify({
            hash: await Hash.make(code),
            code: encryptString(code),
            created_at: now().toIso8601String(),
        });
        const temporary = this.path() + '.' + crypto.randomBytes(4).toString('hex');
        fs.writeFileSync(temporary, contents);
        try {
            fs.chmodSync(temporary, 0o600);
        } catch {
            // @chmod
        }
        fs.renameSync(temporary, this.path());

        return SetupCode.format(code);
    }

    async matches(given: string | null): Promise<boolean> {
        const stored = this.stored();
        const normalized = SetupCode.normalize(given ?? '');

        return stored !== null && normalized.length === LENGTH && (await Hash.check(normalized, stored.hash));
    }

    fingerprint(): string | null {
        const stored = this.stored();
        return stored === null ? null : sha256(stored.hash);
    }

    forget(): void {
        try {
            if (fs.statSync(this.path()).isFile()) fs.unlinkSync(this.path());
        } catch {
            // @unlink / not there
        }
    }

    static format(code: string): string {
        return (SetupCode.normalize(code).match(/.{1,4}/g) ?? ['']).join('-');
    }

    static normalize(code: string): string {
        // strtoupper() is ASCII only.
        return code.replace(/[a-z]/g, (c) => c.toUpperCase()).replace(/[^A-Z0-9]/g, '');
    }

    private stored(): { hash: string; code: string } | null {
        const file = this.path();
        let raw: string;
        try {
            if (!fs.statSync(file).isFile()) return null;
            raw = fs.readFileSync(file, 'utf8');
        } catch {
            return null;
        }

        let stored: unknown;
        try {
            stored = JSON.parse(raw);
        } catch {
            return null;
        }
        const s = stored as Record<string, unknown> | null;

        return s !== null && typeof s === 'object' && typeof s.hash === 'string' && typeof s.code === 'string' ? { hash: s.hash, code: s.code } : null;
    }
}

/** app(SetupCode::class). */
export function setupCode(): SetupCode {
    return new SetupCode();
}
