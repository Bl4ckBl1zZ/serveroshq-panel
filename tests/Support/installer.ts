import fs from 'node:fs';
import { basePath } from '@/server/laravel/paths';

/** The install script's shell functions by name, to run on their own. */
export function installerFunctions(...names: string[]): string {
    const script = fs.readFileSync(basePath('docker/self-hosted/install.sh'), 'utf8');

    return names
        .map((name) => {
            const match = script.match(new RegExp(`^${name}\\(\\) \\{.*\\}$|^${name}\\(\\) \\{[\\s\\S]*?^\\}$`, 'm'));
            if (!match) throw new Error(`No ${name}() in install.sh`);
            return match[0];
        })
        .join('\n');
}
