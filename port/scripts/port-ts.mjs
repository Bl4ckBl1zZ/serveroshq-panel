#!/usr/bin/env node
/**
 * Copies plain TypeScript modules from resources/js to src/ui with the
 * imports rewritten for the React port (the mechanical part of porting a .ts
 * file; files that import 'vue' still need hand work: refs -> hooks/stores).
 *
 *   node port/scripts/port-ts.mjs resources/js/lib/formatting.ts [more files...]
 *   node port/scripts/port-ts.mjs --force ...   # overwrite an existing port
 *
 * resources/js/X.ts -> src/ui/X.ts (same relative path). Prints the files
 * that still import vue/@vueuse so you can finish them by hand. resources/js is read
 * from the last Laravel commit (port/oracle/tree.sh); the paths given are relative to it.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const repo = path.resolve(import.meta.dirname, '../..');
const args = process.argv.slice(2);
const force = args.includes('--force');
const files = args.filter((a) => a !== '--force');

export function rewriteImports(src) {
    return src
        .replace(/from (['"])laravel-vue-i18n\1/g, "from '@/ui/lib/i18n'")
        .replace(/from (['"])@inertiajs\/vue3\1/g, "from '@/ui/lib/inertia'")
        .replace(/from (['"])@inertiajs\/core\1/g, "from '@inertiajs/core'")
        .replace(/from (['"])@lucide\/vue\1/g, "from 'lucide-react'")
        .replace(/from (['"])vue-sonner\1/g, "from 'sonner'")
        .replace(/(['"])@\/(lib|composables|types|components|layouts|pages|routes)\//g, '$1@/ui/$2/')
        .replace(/(['"])@\/(routes|types)\1/g, '$1@/ui/$2$1')
        .replace(/(['"])@\/wayfinder\1/g, "$1@/ui/lib/wayfinder$1")
        .replace(/(['"])(@\/ui\/[^'"]+)\.vue\1/g, '$1$2$1')
        .replace(/(['"])([^'"]+\.svg)\?raw\1/g, '$1$2$1');
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const root = execFileSync(path.join(repo, 'port/oracle/tree.sh'), { encoding: 'utf8' }).trim();
    for (const file of files) {
        const abs = path.resolve(root, file);
        const rel = path.relative(path.join(root, 'resources/js'), abs);
        if (rel.startsWith('..')) {
            console.error(`skip ${file}: not under resources/js`);
            continue;
        }
        const out = path.join(repo, 'src/ui', rel.replace(/\.js$/, '.ts'));
        if (fs.existsSync(out) && !force) {
            console.error(`skip ${file}: ${path.relative(repo, out)} exists (use --force)`);
            continue;
        }
        const src = rewriteImports(fs.readFileSync(abs, 'utf8'));
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, `/** ${path.relative(root, abs)} */\n` + src);
        const needsWork = /from ['"](vue|@vueuse\/core|reka-ui)['"]/.test(src);
        console.log(`${needsWork ? 'NEEDS HAND WORK' : 'ok'}  ${path.relative(repo, out)}`);
    }
}
