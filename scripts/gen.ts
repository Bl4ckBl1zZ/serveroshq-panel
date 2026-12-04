/** Runs every generator (routes, handler indexes). */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const dir = import.meta.dirname;
for (const script of ['gen-routes.ts', 'gen-handlers.ts']) {
    execFileSync(process.execPath, ['--import', 'tsx', path.join(dir, script)], { stdio: 'inherit' });
}
