/**
 * Compiles the server code (src/server/runtime.ts and everything it reaches) into one module
 * graph in `.server/`, which the Next.js entries load at run time (src/serverRuntime.ts). Next
 * never bundles src/server itself, so the process has one copy of every class and module state.
 *
 *   node scripts/build-server.mjs           # once (npm run build runs it before next build)
 *   node scripts/build-server.mjs --watch   # rebuild on change (scripts/dev.mjs uses it)
 *
 * It also builds the worker (.server/worker.mjs) and the console (.server/artisan.mjs).
 *
 * SERVEROS_SERVER_DIR builds into (and serverRuntime.ts loads from) another folder.
 */
import fs from 'node:fs';
import path from 'node:path';
import * as esbuild from 'esbuild';

const root = path.resolve(import.meta.dirname, '..');
export const outdir = path.resolve(root, process.env.SERVEROS_SERVER_DIR || '.server');

export function options(extra = {}) {
    return {
        absWorkingDir: root,
        // worker and artisan: what the self-hosted image runs, so no TypeScript compiler stays in
        // memory next to them. In development both still run from source through tsx.
        entryPoints: { runtime: 'src/server/runtime.ts', worker: 'worker/index.ts', artisan: 'src/server/console/cli.ts' },
        outdir,
        bundle: true,
        // Code splitting keeps the lazily imported controllers and commands lazy.
        splitting: true,
        format: 'esm',
        platform: 'node',
        target: 'node22',
        // node_modules stay where they are; Node resolves them from the root node_modules.
        packages: 'external',
        tsconfig: path.join(root, 'tsconfig.json'),
        outExtension: { '.js': '.mjs' },
        chunkNames: 'chunks/[name]-[hash]',
        // Class and function names are read at run time (PHP class names, error names).
        keepNames: true,
        sourcemap: 'linked',
        logLevel: 'warning',
        // `next/headers` and the like only work inside Next's own bundles.
        plugins: [noNextImports],
        ...extra,
    };
}

const noNextImports = {
    name: 'no-next-imports',
    setup(build) {
        build.onResolve({ filter: /^next(\/|$)/ }, (args) => ({
            errors: [{ text: `src/server must not import ${args.path} (${args.importer}): Next.js APIs belong in src/app.` }],
        }));
    },
};

async function main() {
    const watch = process.argv.includes('--watch');
    fs.rmSync(outdir, { recursive: true, force: true });
    if (!watch) {
        await esbuild.build(options());
        fs.writeFileSync(path.join(outdir, 'package.json'), '{"type":"module"}\n');
        return;
    }
    const ctx = await esbuild.context(
        options({
            plugins: [
                noNextImports,
                {
                    name: 'announce',
                    setup(build) {
                        build.onEnd((result) => {
                            fs.writeFileSync(path.join(outdir, 'package.json'), '{"type":"module"}\n');
                            if (process.send) process.send({ built: result.errors.length === 0 });
                        });
                    },
                },
            ],
        }),
    );
    await ctx.watch();
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
    main().catch((e) => {
        console.error(e);
        process.exit(1);
    });
}
