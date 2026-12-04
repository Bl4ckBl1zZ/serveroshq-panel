/**
 * Mirrors tests/Support/BareWorkspacePaths.php.
 *
 * Finds frontend links to workspace pages written as bare paths ('/machines', `/projects/${id}`)
 * instead of with the workspace in them (a named route, or workspacePath('/...')). The workspace
 * segments come from the route registry: the first segment of every `{workspace}/...` route on
 * the dashboard host. A literal that matches an account-level route ('/settings/profile') is fine.
 *
 *   expect(BareWorkspacePaths.in(path.join(root, 'src/ui'))).toEqual([]);
 *   BareWorkspacePaths.inSource("router.post('/projects', data);", 'Fixture.tsx');  // ["Fixture.tsx:1  '/projects'"]
 *
 * PHP's Route::uri() drops binding fields ({workspace:slug} is {workspace}); the TS registry keeps
 * them, so uris are normalised here first. Dashboard::isWorkspaceRoute() is the router's
 * isWorkspaceRoute() (workspaceRoutes.ts: a '{workspace' uri on the 'dashboard' domain kind).
 * RouteDef has no isFallback; a route counts as the fallback when it says so (`isFallback`)
 * or its uri is Laravel's `{fallbackPlaceholder}`.
 * The source is scanned as UTF-8 bytes, like PHP's preg/substr offsets.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { domainHost, allRoutes } from '@/server/http/router';
import type { RouteDef } from '@/server/http/types';
import { isWorkspaceRoute } from '@/server/http/workspaceRoutes';
import { Edition } from '@/server/support/Edition';
import { Dashboard } from '@/server/support/Workspaces/Dashboard';

/** Route::uri(): the uri without `:field` binding fields. */
function uriOf(route: RouteDef): string {
    return route.uri.replace(/\{(\w+):\w+(\??)\}/g, '{$1$2}');
}

/** Route::getDomain(): the host the route is registered on, null for any. */
function domainOf(route: RouteDef): string | null {
    return domainHost(route.domain[Edition.current()] ?? null);
}

/** Route::$isFallback. */
function isFallback(route: RouteDef): boolean {
    return (route as RouteDef & { isFallback?: boolean }).isFallback === true || uriOf(route) === '{fallbackPlaceholder}';
}

function escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** PHP rtrim() with its default characters. */
function phpRtrim(value: string): string {
    return value.replace(/[ \t\n\r\0\x0B]+$/, '');
}

function latin1(utf8: string): string {
    return Buffer.from(utf8, 'utf8').toString('latin1');
}

function utf8(bytes: string): string {
    return Buffer.from(bytes, 'latin1').toString('utf8');
}

let cachedPattern: string | null = null;

export class BareWorkspacePaths {
    static readonly SKIP: readonly string[] = ['actions', 'routes', 'wayfinder', 'marketing', 'pages/admin', 'components/admin'];

    static in(root: string): string[] {
        const found: string[] = [];
        const base = root.replace(/\/+$/, '');
        for (const file of BareWorkspacePaths.files(root)) {
            found.push(...BareWorkspacePaths.inSource(readFileSync(file, 'utf8'), file.slice(base.length + 1)));
        }

        return found;
    }

    static inSource(source: string, name = 'source'): string[] {
        const found: string[] = [];
        const bytes = latin1(source);
        for (const match of bytes.matchAll(new RegExp(BareWorkspacePaths.pattern(), 'g'))) {
            const offset = match.index ?? 0;
            if (phpRtrim(bytes.slice(0, offset)).endsWith('workspacePath(')) {
                continue;
            }
            const quote = match[1];
            const literal = BareWorkspacePaths.literal(bytes, offset, quote);
            if (!BareWorkspacePaths.accountLevel(literal)) {
                const line = (bytes.slice(0, offset).match(/\n/g) ?? []).length + 1;
                found.push(name + ':' + line + '  ' + quote + utf8(literal) + quote);
            }
        }

        return found;
    }

    static segments(): string[] {
        const segments = new Set<string>();
        for (const route of allRoutes()) {
            if (!isWorkspaceRoute(route)) continue;
            const segment = uriOf(route).split('/')[1] ?? '';
            if (segment !== '' && !segment.startsWith('{')) {
                segments.add(segment);
            }
        }

        return [...segments];
    }

    private static pattern(): string {
        cachedPattern ??= '([\'"`])/(?:' + BareWorkspacePaths.segments().map(escapeRegex).join('|') + ')(?=[/\'"`?#$])';

        return cachedPattern;
    }

    private static literal(source: string, offset: number, quote: string): string {
        const rest = source.slice(offset + 1, offset + 1 + 300);
        let end = rest.length;
        for (let i = 0; i < rest.length; i++) {
            if (rest[i] === quote || rest[i] === '\n') {
                end = i;
                break;
            }
        }

        return rest.slice(0, end);
    }

    private static accountLevel(literal: string): boolean {
        const path = literal.replace(/\$\{[^}]*(\}|$)/g, '\0').split(/[?#]/)[0] ?? '';
        const segments = path.replace(/^\/+/, '').split('/');
        const host = Dashboard.host();

        for (const route of allRoutes()) {
            const domain = domainOf(route);
            if (isFallback(route) || isWorkspaceRoute(route) || !(domain === null || domain === host)) {
                continue;
            }
            const parts = uriOf(route).split('/');
            if (parts.length === segments.length && parts.every((part, i) => part.startsWith('{') || (part === segments[i] && !segments[i].includes('\0')))) {
                return true;
            }
        }

        return false;
    }

    private static files(root: string): string[] {
        const base = root.replace(/\/+$/, '');
        const files: string[] = [];
        const walk = (dir: string) => {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
                const full = dir + '/' + entry.name;
                if (entry.isDirectory()) {
                    walk(full);
                    continue;
                }
                const dot = entry.name.lastIndexOf('.');
                const extension = dot === -1 ? '' : entry.name.slice(dot + 1);
                if (!['vue', 'ts', 'tsx', 'js'].includes(extension)) continue;
                const relative = full.slice(base.length + 1);
                if (BareWorkspacePaths.SKIP.some((skip) => relative.startsWith(skip + '/'))) continue;
                files.push(full);
            }
        };
        walk(base);
        files.sort();

        return files;
    }
}
