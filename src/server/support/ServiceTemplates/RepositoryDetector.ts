/**
 * App\Support\ServiceTemplates\RepositoryDetector (app/Support/ServiceTemplates/RepositoryDetector.php):
 * what a repository is (the template that builds it, the port, the PHP version, example settings,
 * what Railpack would find), from GitHub's API, a GitLab project (GitLabDetector, integrations-devnet),
 * or the machine's repo_inspect job.
 *
 *   await RepositoryDetector.make().detect('https://github.com/acme/shop', workspace)
 *   RepositoryDetector.make().match(['composer.json'], { 'composer.json': '...' })
 */
import { ConnectionException, Http, type PendingRequest } from '@/server/httpClient';
import { rawurlencode } from '@/server/httpClient/php';
import { config } from '@/server/laravel/config';
import { app } from '@/server/laravel/container';
import { ValidationException } from '@/server/laravel/validation';
import type { Workspace } from '@/server/models/Workspace';
import { EnvFile } from '@/server/support/Deploys/EnvFile';
import { DeployRequestPatterns } from '@/server/support/Deploys/patterns';
import { pregMatch } from '@/server/support/Deploys/php';
import { GitHubApp } from '@/server/support/GitHub/GitHubApp';
import { versionCompare } from '@/server/support/Integrations/cloud';
import { GitHubRateLimited } from './GitHubRateLimited';

type Bag = Record<string, unknown>;
type Contents = Record<string, string | null | undefined>;

export interface Match {
    template: string;
    framework: string;
    type: string;
    reasons: string[];
    php?: string;
    healthPath?: string;
    composeFile?: string;
    composePort?: number;
}

export interface RailpackHints {
    language: string | null;
    framework: string | null;
    packageManager: string | null;
    version: string | null;
    startCommand: string | null;
}

export interface Description {
    detected: boolean;
    template: string | null;
    framework: string | null;
    type: string | null;
    reasons: string[];
    php: string | null;
    healthPath: string | null;
    composeFile: string | null;
    composePort: number | null;
    port: number | null;
    railpack: RailpackHints | null;
    envExample: { file: string; variables: { name: string; value: string }[] } | null;
    needsUpdate: string | null;
}

const isRecord = (value: unknown): value is Bag => value !== null && typeof value === 'object' && !Array.isArray(value);

/** json_decode($body, true) as an array, or null. */
function jsonArray(body: string | null | undefined): Bag | unknown[] | null {
    if (body === null || body === undefined) return null;
    try {
        const data = JSON.parse(body) as unknown;
        return data !== null && typeof data === 'object' ? (data as Bag | unknown[]) : null;
    } catch {
        return null;
    }
}

/** A decoded JSON object's keys as PHP isset() sees them. */
const assoc = (value: unknown): Bag => (isRecord(value) ? value : Array.isArray(value) ? Object.fromEntries(value.map((v, i) => [String(i), v])) : {});

const isset = (map: Bag, key: string): boolean => map[key] !== undefined && map[key] !== null;

const mbCut = (value: string, length: number): string => Array.from(value).slice(0, length).join('');

export class RepositoryDetector {
    static readonly phpClass = 'App\\Support\\ServiceTemplates\\RepositoryDetector';

    static readonly TYPE_WEB = 'Web app';

    static readonly TYPE_API = 'API';

    static readonly TYPE_STATIC = 'Static site';

    static readonly TYPE_APP = 'App';

    static readonly COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'];

    static readonly MANIFESTS = ['package.json', 'composer.json', 'requirements.txt', 'pyproject.toml', 'Gemfile', 'Cargo.toml', 'go.mod', 'mix.exs', ...RepositoryDetector.COMPOSE_FILES];

    // Read too when they're there: they say which port, versions and start command.
    static readonly HINTS = ['Dockerfile', 'Procfile', 'Pipfile', 'deno.json', 'deno.jsonc', '.nvmrc', '.node-version', '.python-version', 'runtime.txt', '.tool-versions', 'railpack.json', 'pom.xml', 'build.gradle', 'build.gradle.kts'];

    // Example settings a repository keeps, offered to fill in before the first deploy.
    static readonly ENV_EXAMPLES = ['.env.example', '.env.sample', '.env.template', '.env.dist'];

    // A folder inside the repository: plain names only, so never outside it.
    static readonly BASE_DIR_PATTERN = DeployRequestPatterns.BASE_DIR_PATTERN;

    static readonly PHP_VERSIONS = ['7.4', '8.0', '8.1', '8.2', '8.3', '8.4'];

    // Databases, caches and mail answer on these, not HTTP, so they're never the one to check.
    private static readonly NOT_WEB_PORTS = [22, 25, 465, 587, 1433, 1521, 3306, 5432, 5672, 6379, 11211, 27017];

    private static readonly GITHUB_PATTERN = '#^(?:https?://)?(?:www\\.)?github\\.com/([A-Za-z0-9-]+)/([A-Za-z0-9._-]+?)(?:\\.git)?(?:/tree/([^?\\#]+))?/?$#';

    /** app(RepositoryDetector::class): a test can bind a fake under the PHP class name. */
    static make(): RepositoryDetector {
        return app.make<RepositoryDetector>(RepositoryDetector.phpClass, () => new RepositoryDetector());
    }

    async detect(url: string, workspace: Workspace | null = null, autoBuild = true): Promise<Bag> {
        const { GitLabDetector } = await import('@/server/support/Integrations/GitLab/GitLabDetector');
        const gitlab = GitLabDetector.make();
        if (await gitlab.handles(url, workspace)) {
            return gitlab.detect(this, url, workspace);
        }

        const [owner, name, tree] = this.parse(url);
        // The detector is shared by the whole process, so the workspace's token stays with this call.
        const token = workspace === null ? null : await GitHubApp.make().tokenFor(workspace, owner, name);

        const repo = await this.api(token, `repos/${owner}/${name}`);
        if (repo === null || (token === null && !RepositoryDetector.isPublic(assoc(repo)))) {
            throw ValidationException.withMessages({ repository: await RepositoryDetector.notFound(workspace, owner) });
        }

        const [branch, baseDir, commit] = await this.branchAndFolder(token, owner, name, tree, String(assoc(repo).default_branch ?? ''));
        const sha = String(commit.sha ?? '');

        let files: string[];
        if (baseDir === null) {
            const listing = assoc((await this.api(token, `repos/${owner}/${name}/git/trees/${sha}`)) ?? { tree: [] });
            const tree = Array.isArray(listing.tree) ? listing.tree : isRecord(listing.tree) ? Object.values(listing.tree) : [];
            files = tree.filter(isRecord).filter((entry) => 'path' in entry).map((entry) => entry.path as string);
        } else {
            const listing = await this.api(token, `repos/${owner}/${name}/contents/${baseDir.split('/').map(rawurlencode).join('/')}?ref=${sha}`);
            if (!Array.isArray(listing)) {
                throw ValidationException.withMessages({ repository: `Couldn’t find the folder ${baseDir} on the ${branch} branch.` });
            }
            files = listing.map((entry) => (isRecord(entry) ? (entry.name ?? null) : null)).filter((n): n is string => typeof n === 'string');
        }

        const contents: Contents = {};
        for (const manifest of [...RepositoryDetector.MANIFESTS, ...RepositoryDetector.HINTS, ...RepositoryDetector.ENV_EXAMPLES]) {
            if (files.includes(manifest)) {
                contents[manifest] = await this.raw(token, owner, name, sha, baseDir === null ? manifest : `${baseDir}/${manifest}`);
            }
        }

        return {
            repo: `https://github.com/${owner}/${name}.git`,
            branch,
            commit: sha,
            baseDir,
            ...this.describe(files, contents, baseDir, autoBuild),
        };
    }

    /**
     * What a repository is, from its files at the root (or the app's folder) and the contents of
     * the ones that say how it's built. Nothing recognised falls back to Railpack (auto-build)
     * when the machine's daemon can build with it.
     */
    describe(files: string[], contents: Contents, baseDir: string | null = null, autoBuild = true): Description {
        let match = this.match(files, contents);
        const railpack = RepositoryDetector.railpackHints(files, contents);
        let needsUpdate: string | null = null;

        if (match === null && autoBuild) {
            const label = railpack?.framework ?? railpack?.language ?? null;
            match = this.found(
                'auto-build',
                label ?? 'Your own code',
                RepositoryDetector.TYPE_APP,
                label === null
                    ? 'ServerOS doesn’t recognise it by name, so Railpack works out how to build and start it from its files.'
                    : `It’s ${label}, and Railpack builds it without a Dockerfile.`,
            );
        }
        if ((match?.template ?? null) === 'auto-build' && !autoBuild) {
            match = null;
            needsUpdate = 'Update the ServerOS daemon on this machine to build apps without a Dockerfile.';
        } else if (match === null) {
            needsUpdate = 'Update the ServerOS daemon on this machine to build apps without a Dockerfile.';
        }
        if (match !== null && match.template === 'auto-build' && typeof railpack?.startCommand === 'string') {
            match.reasons.push(`Its Procfile starts it with ${railpack.startCommand}.`);
        }

        let port: number | null = null;
        if (match !== null && match.template === 'custom-dockerfile' && (port = RepositoryDetector.exposedPort(String(contents.Dockerfile ?? ''))) !== null) {
            match.reasons.push(`Its Dockerfile exposes port ${port}, so that’s the one served.`);
        }
        if (match !== null && match.template === 'compose-file') {
            port = match.composePort ?? null;
        }
        // The daemon runs a Compose file from the repository's root, so one in the folder is named by its full path.
        if (baseDir !== null && match !== null && match.composeFile !== undefined) {
            match.composeFile = `${baseDir}/${match.composeFile}`;
        }

        return {
            detected: match !== null,
            template: match?.template ?? null,
            framework: match?.framework ?? null,
            type: match?.type ?? null,
            reasons: match?.reasons ?? [],
            php: match?.php ?? null,
            healthPath: match?.healthPath ?? null,
            composeFile: match?.composeFile ?? null,
            composePort: match?.composePort ?? null,
            port,
            railpack,
            envExample: RepositoryDetector.envExample(contents),
            needsUpdate: match === null ? needsUpdate : null,
        };
    }

    /** What a repository on any git host is, from the machine's repo_inspect job: the same answer detect() gives for GitHub. */
    fromInspect(result: Bag, repo: string, baseDir: string | null, autoBuild = true): Bag {
        const files = (Array.isArray(result.files) ? result.files : isRecord(result.files) ? Object.values(result.files) : []).filter((f): f is string => typeof f === 'string');
        const contents: Contents = {};
        for (const [path, body] of Object.entries(isRecord(result.contents) ? result.contents : Array.isArray(result.contents) ? Object.fromEntries(result.contents.map((v, i) => [String(i), v])) : {})) {
            if (typeof body === 'string') contents[path] = body;
        }
        const commit = typeof result.commit === 'string' && /^[0-9a-f]{40}$/i.test(result.commit) ? result.commit.toLowerCase() : null;
        const branch = typeof result.ref === 'string' && result.ref !== '' ? result.ref : typeof result.default_branch === 'string' ? result.default_branch : null;
        const truncated = result.truncated;

        return {
            repo,
            branch,
            commit,
            baseDir,
            ...this.describe(files, contents, baseDir, autoBuild),
            truncated: !(truncated === undefined || truncated === null || truncated === false || truncated === 0 || truncated === '' || truncated === '0'),
        };
    }

    /** The first port a Dockerfile EXPOSEs, like EXPOSE 8080 or EXPOSE 8080/tcp. */
    static exposedPort(dockerfile: string): number | null {
        const m = /^[ \t\r\n\f\v]*EXPOSE[ \t\r\n\f\v]+(\d{1,5})(?:\/tcp)?\b/im.exec(dockerfile);
        if (m === null) return null;
        const port = parseInt(m[1], 10);

        return port >= 1 && port <= 65535 ? port : null;
    }

    /** The settings an example file in the repository lists, with their example values, for the dialog to offer. */
    static envExample(contents: Contents): { file: string; variables: { name: string; value: string }[] } | null {
        for (const file of RepositoryDetector.ENV_EXAMPLES) {
            const body = contents[file];
            if (typeof body !== 'string') continue;
            const parsed = EnvFile.parse(body);
            const entries = Object.entries(parsed.variables);
            if (entries.length === 0) continue;

            return { file, variables: entries.map(([name, value]) => ({ name, value })) };
        }

        return null;
    }

    /** What Railpack would find: the language, framework, package manager and version, and a Procfile's start command. */
    static railpackHints(files: string[], contents: Contents): RailpackHints | null {
        const has = (file: string) => files.includes(file);
        const json = (body: string | null | undefined): Bag => assoc(jsonArray(String(body ?? '')));
        const first = (candidates: string[]): string | null => {
            for (const file of candidates) {
                const text = String(contents[file] ?? '');
                const token = text.replace(/^\n+/, '').split('\n')[0] ?? '';
                const line = token.trim();
                if (line !== '') return line;
            }
            return null;
        };
        let start: string | null = null;
        const procfile = /^web:[ \t\r\f\v]*(.+)$/m.exec(String(contents.Procfile ?? ''));
        if (procfile !== null) start = procfile[1].trim();
        const hint = (language: string, framework: string | null, manager: string | null, version: string | null = null): RailpackHints => ({
            language,
            framework,
            packageManager: manager,
            version: version === null ? null : mbCut(version, 40),
            startCommand: start === null ? null : mbCut(start, 300),
        });

        if (has('package.json')) {
            const pkg = json(contents['package.json']);
            const deps = { ...assoc(pkg.dependencies), ...assoc(pkg.devDependencies) };
            let framework: string | null = null;
            for (const [dep, label] of Object.entries({
                next: 'Next.js',
                nuxt: 'Nuxt',
                '@sveltejs/kit': 'SvelteKit',
                astro: 'Astro',
                '@remix-run/node': 'Remix',
                '@nestjs/core': 'NestJS',
                express: 'Express',
                fastify: 'Fastify',
                hono: 'Hono',
                vite: 'Vite',
            })) {
                if (isset(deps, dep)) {
                    framework = label;
                    break;
                }
            }
            const manager = has('bun.lock') || has('bun.lockb') ? 'bun' : has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : 'npm';
            const engines = assoc(pkg.engines);
            const version = first(['.nvmrc', '.node-version']) ?? (typeof engines.node === 'string' ? engines.node : null);

            return hint(manager === 'bun' ? 'Bun' : 'Node.js', framework, manager, version);
        }
        if (has('deno.json') || has('deno.jsonc')) return hint('Deno', null, 'deno');
        const python = (String(contents['requirements.txt'] ?? '') + String(contents['pyproject.toml'] ?? '') + String(contents.Pipfile ?? '')).toLowerCase();
        if (has('requirements.txt') || has('pyproject.toml') || has('Pipfile')) {
            const framework = python.includes('django') ? 'Django' : python.includes('fastapi') ? 'FastAPI' : python.includes('flask') ? 'Flask' : null;
            const manager = has('uv.lock') ? 'uv' : has('poetry.lock') ? 'poetry' : has('Pipfile') ? 'pipenv' : 'pip';
            const runtime = /python-([\d.]+)/.exec(String(contents['runtime.txt'] ?? ''));
            const version = first(['.python-version']) ?? (runtime !== null ? runtime[1] : null);

            return hint('Python', framework, manager, version);
        }
        if (has('composer.json')) {
            const require = assoc(json(contents['composer.json']).require);

            return hint(
                'PHP',
                isset(require, 'laravel/framework') ? 'Laravel' : isset(require, 'symfony/framework-bundle') ? 'Symfony' : null,
                'composer',
                typeof require.php === 'string' ? require.php : null,
            );
        }
        if (has('Gemfile')) {
            const gems = String(contents.Gemfile ?? '').toLowerCase();

            return hint('Ruby', gems.includes('rails') ? 'Rails' : gems.includes('sinatra') ? 'Sinatra' : null, 'bundler');
        }
        if (has('go.mod')) {
            const go = String(contents['go.mod'] ?? '');
            const version = /^go[ \t\r\n\f\v]+([\d.]+)/m.exec(go);

            return hint('Go', go.includes('go.laravel.com') ? 'Laravel' : null, 'go', version !== null ? version[1] : null);
        }
        if (has('Cargo.toml')) {
            return hint('Rust', String(contents['Cargo.toml'] ?? '').includes('laravel-rust') ? 'Laravel' : null, 'cargo');
        }
        if (has('pom.xml') || has('build.gradle') || has('build.gradle.kts')) {
            const build = String(contents['pom.xml'] ?? '') + String(contents['build.gradle'] ?? '') + String(contents['build.gradle.kts'] ?? '');

            return hint('Java', build.includes('spring-boot') ? 'Spring Boot' : null, has('pom.xml') ? 'maven' : 'gradle');
        }
        if (has('mix.exs')) {
            return hint('Elixir', String(contents['mix.exs'] ?? '').includes(':phoenix') ? 'Phoenix' : null, 'mix');
        }
        if (has('index.html')) return hint('Static site', null, null);
        if (start !== null) return hint('Shell', null, null);

        return null;
    }

    match(files: string[], contents: Contents): Match | null {
        let compose: { file: string; body: string } | null = null;
        for (const file of RepositoryDetector.COMPOSE_FILES) {
            if (files.includes(file)) {
                compose = { file, body: String(contents[file] ?? '') };
                break;
            }
        }
        // Laravel Sail's file only works on a laptop, so it's never the way to deploy.
        if (compose !== null && compose.body.includes('laravel/sail')) compose = null;

        // A Compose file that builds this code is how it's meant to run. One that only starts
        // images is usually for development, so the framework wins, unless nothing else is recognised.
        if (compose !== null && /^[ \t\r\n\f\v]*build:/m.test(compose.body)) {
            return this.composeFound(compose.file, compose.body, 'It builds this code, so it runs the whole stack.');
        }
        const match = this.framework(files, contents);
        if (compose === null) return match;
        if (match === null) {
            return this.composeFound(compose.file, compose.body, 'It runs as a stack, like docker compose up.');
        }
        match.reasons.push(`There’s a ${compose.file} too. To run that instead, choose Your own Docker Compose file.`);
        match.composeFile = compose.file;
        const port = RepositoryDetector.publishedPort(compose.body);
        if (port !== null) match.composePort = port;

        return match;
    }

    private composeFound(file: string, body: string, why: string): Match {
        const found: Match = { ...this.found('compose-file', 'Docker Compose', RepositoryDetector.TYPE_APP, `Has a ${file}. ${why}`), composeFile: file };
        const port = RepositoryDetector.publishedPort(body);
        if (port !== null) {
            found.composePort = port;
            found.reasons.push(`It publishes port ${port}, so that’s the one checked and served.`);
        } else {
            found.reasons.push('It doesn’t publish a port. Publish the web one (like "127.0.0.1:8080:80") to give it a domain.');
        }

        return found;
    }

    /** The first web port a Compose file publishes on the machine, from "8080:80", "127.0.0.1:8080:80", "${PORT:-8080}:80" or published: 8080. */
    static publishedPort(compose: string): number | null {
        const host = '(?:(?:\\d{1,3}\\.){3}\\d{1,3}:|\\[[0-9a-fA-F:]+\\]:)?';
        const port = '(?:(\\d{1,5})|\\$\\{[A-Za-z_][A-Za-z0-9_]*:?-(\\d{1,5})\\})';
        const found = new Map<number, number>();
        // PCRE's \s is ASCII whitespace and `$` (with m) matches before each newline.
        const ws = '[ \\t\\n\\r\\f\\v]';
        const short = new RegExp(`^${ws}*-${ws}*["']?${host}${port}:\\d{1,5}(?:\\/(?:tcp|udp))?["']?${ws}*(?:#.*)?$`, 'gm');
        for (const m of compose.matchAll(short)) {
            found.set(Buffer.byteLength(compose.slice(0, m.index)), parseInt((m[1] ?? '') !== '' ? m[1] : (m[2] ?? '0'), 10) || 0);
        }
        const long = new RegExp(`^${ws}*published:${ws}*["']?(\\d{1,5})["']?${ws}*(?:#.*)?$`, 'gm');
        for (const m of compose.matchAll(long)) {
            found.set(Buffer.byteLength(compose.slice(0, m.index)), parseInt(m[1], 10));
        }
        for (const candidate of [...found.entries()].sort(([a], [b]) => a - b).map(([, v]) => v)) {
            if (candidate >= 1 && candidate <= 65535 && !RepositoryDetector.NOT_WEB_PORTS.includes(candidate)) return candidate;
        }

        return null;
    }

    private framework(files: string[], contents: Contents): Match | null {
        const has = (file: string) => files.includes(file);
        const T = RepositoryDetector;

        if (has('Dockerfile')) return this.found('custom-dockerfile', 'Dockerfile', T.TYPE_APP, 'Has a Dockerfile at the root, so it builds as is.');

        if (has('hugo.toml') || has('hugo.yaml') || has('hugo.json')) return this.found('hugo', 'Hugo', T.TYPE_STATIC, 'Has a Hugo config at the root.');

        const composer = jsonArray(contents['composer.json']);
        if (composer !== null) {
            const c = assoc(composer);
            const require = { ...assoc(c.require), ...assoc(c['require-dev']) };
            const found = isset(require, 'laravel/framework')
                ? this.found('laravel', 'Laravel', T.TYPE_WEB, 'composer.json requires laravel/framework.')
                : isset(require, 'symfony/framework-bundle')
                  ? this.found('symfony', 'Symfony', T.TYPE_WEB, 'composer.json requires symfony/framework-bundle.')
                  : this.found('php', 'PHP', T.TYPE_WEB, 'Has a composer.json.');
            const [php, why] = RepositoryDetector.phpFor(c);
            found.php = php;
            found.reasons.push(why);
            const laravel = RepositoryDetector.major(assoc(c.require)['laravel/framework'] ?? null);
            if (laravel !== null && laravel < 11) {
                found.healthPath = '/';
                found.reasons.push(`Laravel ${laravel} has no /up route, so check / for health.`);
            }

            return found;
        }

        const packageJson = jsonArray(contents['package.json']);
        if (packageJson !== null) {
            const pkg = assoc(packageJson);
            const deps = { ...assoc(pkg.dependencies), ...assoc(pkg.devDependencies) };
            const bun = has('bun.lockb') || has('bun.lock');
            const api: Record<string, string> = { '@nestjs/core': 'NestJS', express: 'Express', fastify: 'Fastify', hono: 'Hono', koa: 'Koa' };

            for (const [dep, [template, label]] of Object.entries({ next: ['nextjs', 'Next.js'], nuxt: ['nuxt', 'Nuxt'], '@sveltejs/kit': ['sveltekit', 'SvelteKit'] })) {
                if (isset(deps, dep)) return this.found(template, label, T.TYPE_WEB, `package.json depends on ${dep}.`);
            }
            if (isset(deps, 'astro')) return this.found('astro', 'Astro', T.TYPE_STATIC, 'package.json depends on astro.');
            if (isset(deps, '@remix-run/node') || isset(deps, '@remix-run/react')) return this.found('remix', 'Remix', T.TYPE_WEB, 'package.json depends on Remix.');
            if (isset(deps, '@angular/core')) return this.found('angular', 'Angular', T.TYPE_STATIC, 'package.json depends on @angular/core.');
            if (isset(deps, '@nestjs/core') && !bun) return this.found('nestjs', 'NestJS', T.TYPE_API, 'package.json depends on @nestjs/core.');
            for (const [dep, label] of Object.entries(api)) {
                if (isset(deps, dep)) return this.found(bun ? 'bun' : 'node', label, T.TYPE_API, `package.json depends on ${dep}.`);
            }
            if (isset(deps, 'vite') && !isset(assoc(pkg.scripts), 'start')) return this.found('vite-spa', 'Vite', T.TYPE_STATIC, 'Builds with Vite and has no server to start.');

            return bun ? this.found('bun', 'Bun', T.TYPE_APP, 'Has a Bun lockfile.') : this.found('node', 'Node.js', T.TYPE_APP, 'Has a package.json.');
        }

        if (has('deno.json') || has('deno.jsonc')) return this.found('deno', 'Deno', T.TYPE_APP, 'Has a deno.json.');

        if (String(contents['mix.exs'] ?? '').includes(':phoenix')) return this.found('phoenix', 'Phoenix', T.TYPE_WEB, 'mix.exs depends on phoenix.');

        const python = `${contents['requirements.txt'] ?? ''}\n${contents['pyproject.toml'] ?? ''}`.toLowerCase();
        if (python.trim() !== '') {
            if (python.includes('django')) return this.found('django', 'Django', T.TYPE_WEB, 'Python dependencies include Django.');
            if (python.includes('fastapi')) return this.found('fastapi', 'FastAPI', T.TYPE_API, 'Python dependencies include FastAPI.');
            if (python.includes('flask')) return this.found('flask', 'Flask', T.TYPE_WEB, 'Python dependencies include Flask.');

            return this.found('auto-build', 'Python', T.TYPE_APP, 'Has Python dependencies but no web framework ServerOS knows by name, so Railpack builds it.');
        }
        if (has('Pipfile')) return this.found('auto-build', 'Python', T.TYPE_APP, 'Has a Pipfile, so Railpack builds it with pipenv.');

        if (String(contents.Gemfile ?? '').toLowerCase().includes('rails')) return this.found('rails', 'Ruby on Rails', T.TYPE_WEB, 'The Gemfile includes rails.');
        if (has('Gemfile')) return this.found('auto-build', 'Ruby', T.TYPE_APP, 'Has a Gemfile, so Railpack builds it with Bundler.');

        if (has('go.mod')) {
            const go = String(contents['go.mod'] ?? '');
            if (/^[ \t\r\n\f\v]*(require[ \t\r\n\f\v]+)?go\.laravel\.com[ \t\r\n\f\v]/m.test(go)) {
                return this.found('laravel-go', 'Laravel Go', T.TYPE_WEB, 'go.mod requires go.laravel.com.');
            }
            const api = /gin-gonic\/gin|labstack\/echo|gofiber\/fiber|go-chi\/chi/.test(go);

            return this.found('go', 'Go', api ? T.TYPE_API : T.TYPE_APP, 'Has a go.mod.');
        }

        if (has('Cargo.toml')) {
            const cargo = String(contents['Cargo.toml'] ?? '');
            if (/^[ \t\r\n\f\v]*laravel-rust[ \t\r\n\f\v]*=/m.test(cargo)) {
                return this.found('laravel-rust', 'Laravel Rust', T.TYPE_WEB, 'Cargo.toml depends on laravel-rust.');
            }
            const api = /^[ \t\r\n\f\v]*(axum|actix-web|rocket|warp)[ \t\r\n\f\v]*=/m.test(cargo);

            return this.found('rust', 'Rust', api ? T.TYPE_API : T.TYPE_APP, 'Has a Cargo.toml.');
        }

        if (has('pom.xml') || has('build.gradle') || has('build.gradle.kts')) return this.found('spring-boot', 'Spring Boot', T.TYPE_WEB, 'Has a Maven or Gradle build.');

        if (files.some((file) => /\.(csproj|sln)\n?$/.test(file))) return this.found('dotnet', '.NET', T.TYPE_WEB, 'Has a .NET project file.');

        if (has('mix.exs')) return this.found('auto-build', 'Elixir', T.TYPE_APP, 'Has a mix.exs, so Railpack builds it.');

        if (has('index.html')) return this.found('static-site', 'Static site', T.TYPE_STATIC, 'Has an index.html and nothing to build.');

        if (has('Procfile')) return this.found('auto-build', 'Procfile', T.TYPE_APP, 'Has a Procfile, so Railpack starts it the way that says.');

        return null;
    }

    /** The PHP version a composer.json runs on, and why. */
    static phpFor(composer: Bag): [string, string] {
        const require = assoc(composer.require);
        const laravel = RepositoryDetector.major(require['laravel/framework'] ?? null);
        if (laravel !== null && laravel < 11) {
            const php = laravel <= 6 ? '7.4' : laravel <= 8 ? '8.1' : laravel === 9 ? '8.2' : '8.3';

            return [php, `Laravel ${laravel} runs on PHP ${php} at the newest.`];
        }

        const constraint = typeof require.php === 'string' || typeof require.php === 'number' ? String(require.php) : '';
        if (constraint !== '') {
            for (const version of [...RepositoryDetector.PHP_VERSIONS].reverse()) {
                if (RepositoryDetector.allows(constraint, version)) return [version, `composer.json asks for PHP ${constraint}.`];
            }
        }

        return ['8.4', 'No PHP version is pinned, so the newest.'];
    }

    private static major(constraint: unknown): number | null {
        if (typeof constraint !== 'string') return null;
        const m = /(\d+)/.exec(constraint);

        return m === null ? null : parseInt(m[1], 10);
    }

    private static allows(constraint: string, version: string): boolean {
        for (let alternative of constraint.trim().split(/\s*\|\|?\s*/)) {
            alternative = alternative.trim();
            if (alternative === '') continue;
            const range = /^v?([\d.]+)\s+-\s+v?([\d.]+)$/.exec(alternative);
            if (range !== null) alternative = `>=${range[1]} <=${RepositoryDetector.upTo(range[2])}`;
            const bounds = alternative.split(/[\s,]+/);
            for (const candidate of [`${version}.0`, `${version}.99`]) {
                if (bounds.every((bound) => RepositoryDetector.meets(candidate, bound))) return true;
            }
        }

        return false;
    }

    private static meets(candidate: string, bound: string): boolean {
        const m = /^(\^|~|>=|<=|>|<|!=|==|=)?\s*v?(\d+)(?:\.(\d+|\*))?(?:\.(\d+|\*))?/.exec(bound);
        if (m === null) return true;
        const op = m[1] ?? '';
        const major = parseInt(m[2], 10);
        const minor = m[3] ?? null;
        const patch = m[4] ?? null;
        const [cMajor, cMinor] = candidate.split('.').map((p) => parseInt(p, 10) || 0);

        if (minor === '*' || patch === '*') {
            return cMajor === major && (minor === '*' || cMinor === parseInt(String(minor), 10));
        }
        const low = `${major}.${parseInt(minor ?? '0', 10)}.${parseInt(patch ?? '0', 10)}`;
        const cmp = (a: string, b: string) => versionCompare(a, b);

        switch (op) {
            case '^':
                return cmp(candidate, low) >= 0 && cMajor === major;
            case '~':
                return cmp(candidate, low) >= 0 && (patch !== null ? cMajor === major && cMinor === parseInt(String(minor), 10) : cMajor === major);
            case '>=':
                return cmp(candidate, low) >= 0;
            case '>':
                return cmp(candidate, RepositoryDetector.upTo(low)) > 0;
            case '<':
                return cmp(candidate, low) < 0;
            case '<=':
                return cmp(candidate, RepositoryDetector.upTo(low)) <= 0;
            case '!=':
                return true;
            default:
                return cMajor === major && (minor === null || cMinor === parseInt(minor, 10));
        }
    }

    private static upTo(version: string): string {
        const parts = version.split('.');

        return parts.filter((p) => p !== '').length >= 3 ? version : `${parts[0]}.${parts[1] ?? '0'}.99`;
    }

    private found(template: string, framework: string, type: string, reason: string): Match {
        return { template, framework, type, reasons: [reason] };
    }

    /**
     * The branch and folder a /tree/ link points at. Branch names can have slashes too, so the
     * shortest prefix GitHub knows as a branch (or tag or commit) wins, and the rest is the folder.
     */
    private async branchAndFolder(token: string | null, owner: string, name: string, tree: string | null, fallback: string): Promise<[string, string | null, Bag]> {
        const parts = tree === null ? [] : tree.split('/').filter((p) => p !== '');
        if (parts.length === 0) {
            const commit = await this.api(token, `repos/${owner}/${name}/commits/${rawurlencode(fallback)}`);
            if (commit === null) throw ValidationException.withMessages({ repository: `Couldn’t find the ${fallback} branch.` });

            return [fallback, null, assoc(commit)];
        }

        for (let i = 1; i <= Math.min(parts.length, 4); i++) {
            const branch = parts.slice(0, i).join('/');
            const commit = await this.api(token, `repos/${owner}/${name}/commits/${rawurlencode(branch)}`);
            if (commit === null) continue;
            const folder = parts.slice(i).join('/');
            if (folder !== '' && !pregMatch(RepositoryDetector.BASE_DIR_PATTERN, folder)) {
                throw ValidationException.withMessages({ repository: `${folder} isn’t a folder ServerOS can build from.` });
            }

            return [branch, folder === '' ? null : folder, assoc(commit)];
        }

        throw ValidationException.withMessages({ repository: `Couldn’t find the ${parts[0]} branch.` });
    }

    /** Whether the panel reads it through GitHub: a github.com link, or owner/name. */
    static onGitHub(url: string): boolean {
        url = url.trim();

        return pregMatch('#^([A-Za-z0-9-]+)/([A-Za-z0-9._-]+)$#', url) || pregMatch(RepositoryDetector.GITHUB_PATTERN, url);
    }

    private parse(url: string): [string, string, string | null] {
        url = url.trim();
        let m = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\n?$/.exec(url);
        if (m !== null) return [m[1], m[2], null];
        m = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:\/tree\/([^?#]+))?\/?\n?$/.exec(url);
        if (m !== null) return [m[1], m[2], m[3] !== undefined ? m[3].replace(/\/+$/, '') : null];

        throw ValidationException.withMessages({ repository: 'Paste a GitHub link, like https://github.com/you/app.' });
    }

    /** An object, or a list for a folder's contents; null when GitHub doesn't have it. */
    private async api(token: string | null, path: string): Promise<Bag | unknown[] | null> {
        let response;
        try {
            response = await this.client(token).get(`https://api.github.com/${path}`);
        } catch (e) {
            if (e instanceof ConnectionException) throw ValidationException.withMessages({ repository: 'Couldn’t reach GitHub. Try again in a moment.' });
            throw e;
        }

        if (response.status() === 403 || response.status() === 429) {
            throw GitHubRateLimited.withMessages({ repository: 'GitHub is rate limiting us. Try again in a few minutes.' });
        }

        if (!response.successful()) return null;
        const data = response.json();

        return data !== null && typeof data === 'object' ? (data as Bag | unknown[]) : null;
    }

    private async raw(token: string | null, owner: string, name: string, sha: string, file: string): Promise<string | null> {
        try {
            const response = await this.client(token).get(`https://raw.githubusercontent.com/${owner}/${name}/${sha}/${file}`);
            return response.successful() ? response.body() : null;
        } catch (e) {
            if (e instanceof ConnectionException) return null;
            throw e;
        }
    }

    static async notFound(workspace: Workspace | null, owner: string): Promise<string> {
        if (!(await GitHubApp.enabled()) || workspace === null) {
            return 'That repository doesn’t exist, or it’s private. Only public GitHub repositories work for now.';
        }
        if (await GitHubApp.connected(workspace, owner)) {
            return `That repository doesn’t exist, or isn’t one ${owner} shared with ServerOS. Add it to the ServerOS app’s repositories on GitHub, then try again.`;
        }

        return 'That repository doesn’t exist, or it’s private. To deploy private repositories, connect GitHub in Settings → General.';
    }

    static isPublic(repo: Bag): boolean {
        return (repo.private ?? false) === false && (repo.visibility ?? 'public') === 'public';
    }

    private client(token: string | null): PendingRequest {
        const bearer = token ?? config('services.github.token');
        let client = Http.timeout(8).withHeaders({ Accept: 'application/vnd.github+json', 'User-Agent': 'ServerOS' });
        if (typeof bearer === 'string' && bearer !== '') client = client.withToken(bearer);

        return client;
    }
}
