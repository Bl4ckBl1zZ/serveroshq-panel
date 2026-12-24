/**
 * App\Support\WorkspaceSlugs (app/Support/WorkspaceSlugs.php): checks, generates and
 * suggests workspace slugs.
 *
 *   await workspaceSlugs().generate('Alex Rivera', 'alex@example.com')   // 'alex-rivera'
 *   await workspaceSlugs().suggest('northwind')                          // ['northwind-hq', ...]
 *   validate(input, { workspace: ['nullable', ...workspaceSlugs().rules()] })
 */
import crypto from 'node:crypto';
import { now } from '@/server/laravel/clock';
import { Str } from '@/server/laravel/str';
import { Rule, type RuleItem } from '@/server/laravel/validation';
import { Workspace } from '@/server/models/Workspace';

/** PHP trim($value, '-'). */
function trimDashes(value: string): string {
    return value.replace(/^-+|-+$/g, '');
}

/** PHP random_int($min, $max), inclusive. */
function randomInt(min: number, max: number): number {
    return crypto.randomInt(min, max + 1);
}

export class WorkspaceSlugs {
    static phpClass = 'App\\Support\\WorkspaceSlugs';

    static readonly MIN_LENGTH = 3;
    static readonly MAX_LENGTH = 32;
    static readonly PATTERN = '/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/';
    static readonly PATTERN_REGEX = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

    static readonly RESERVED: readonly string[] = [
        'about', 'account', 'accounts', 'admin', 'administrator', 'api', 'app', 'apps', 'ask',
        'assets', 'auth', 'billing', 'blog', 'build', 'careers', 'cdn', 'changelog', 'checkout',
        'cloud', 'console', 'contact', 'creators', 'dashboard', 'deck', 'demo', 'dev', 'discord', 'docs',
        'donate', 'email', 'feedback', 'forgot-password', 'ftp', 'github', 'health', 'help', 'home',
        'imap', 'install', 'integrations', 'internal', 'invitations', 'join-requests', 'locale',
        'login', 'logout', 'mail', 'mcp', 'my', 'ns1', 'ns2', 'oauth', 'panel', 'partners',
        'passkeys', 'pitch', 'pop', 'portal', 'register', 'reset-password', 'root', 'scim',
        'security', 'serveros', 'settings', 'shape', 'shop', 'signin', 'signup', 'smtp', 'sso',
        'staging', 'start', 'startups', 'static', 'status', 'storage', 'store', 'support', 'synteq',
        'system', 'test', 'themes', 'two-factor-challenge', 'unsubscribe', 'user', 'users',
        'vendor', 'waitlist', 'webhooks', 'workspace', 'workspaces', 'www',
    ];

    static routePattern(): string {
        const reserved = WorkspaceSlugs.RESERVED.map((word) => word.replace(/[.\\+*?[^\]$(){}=!<>|:\-#/]/g, '\\$&')).join('|');
        return '(?!(?:' + reserved + ')(?![a-z0-9-]))[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';
    }

    rules(): RuleItem[] {
        return [
            'string',
            'min:' + WorkspaceSlugs.MIN_LENGTH,
            'max:' + WorkspaceSlugs.MAX_LENGTH,
            'regex:' + WorkspaceSlugs.PATTERN,
            Rule.notIn([...WorkspaceSlugs.RESERVED]),
            async (_attribute: string, value: unknown, fail: (message: string) => unknown) => {
                if (typeof value !== 'string' || !(await Workspace.query().where('slug', value).exists())) return;

                const suggestions = await this.suggest(value, 2);

                fail(suggestions.length === 0 ? 'That workspace name is taken.' : 'That workspace name is taken. Try ' + joinWith(suggestions, ', ', ' or ') + '.');
            },
        ];
    }

    normalize(value: string): string {
        const slug = Str.slug(Str.ascii(value));
        return trimDashes(Str.limit(slug, WorkspaceSlugs.MAX_LENGTH, ''));
    }

    async isAvailable(slug: string): Promise<boolean> {
        return (await this.problemWith(slug)) === null;
    }

    async problemWith(slug: string): Promise<string | null> {
        const length = Buffer.byteLength(slug);
        if (length < WorkspaceSlugs.MIN_LENGTH || length > WorkspaceSlugs.MAX_LENGTH) {
            return `Use between ${WorkspaceSlugs.MIN_LENGTH} and ${WorkspaceSlugs.MAX_LENGTH} characters.`;
        }

        if (!WorkspaceSlugs.PATTERN_REGEX.test(slug)) {
            return 'Use lowercase letters, numbers and hyphens, starting and ending with a letter or number.';
        }

        if (WorkspaceSlugs.RESERVED.includes(slug)) {
            return 'That name is reserved.';
        }

        if (await Workspace.query().where('slug', slug).exists()) {
            return 'That workspace name is taken.';
        }

        return null;
    }

    async generate(name: string, email = ''): Promise<string> {
        const base = this.baseFrom(name, email);

        if (await this.isAvailable(base)) return base;

        return (await this.suggest(base, 1))[0] ?? this.randomSlug();
    }

    async suggest(value: string, count = 3): Promise<string[]> {
        let base = this.normalize(value);

        if (Buffer.byteLength(base) < WorkspaceSlugs.MIN_LENGTH) {
            base = trimDashes(base + '-workspace');
        }

        let suggestions: string[] = [];

        for (let attempt = 0; attempt < 5 && suggestions.length < count; attempt++) {
            const candidates = [
                ...new Set(
                    this.candidatesFor(base, attempt)
                        .filter((slug) => !suggestions.includes(slug))
                        .filter((slug) => Buffer.byteLength(slug) <= WorkspaceSlugs.MAX_LENGTH && WorkspaceSlugs.PATTERN_REGEX.test(slug) && !WorkspaceSlugs.RESERVED.includes(slug)),
                ),
            ];

            const taken = candidates.length === 0 ? [] : ((await Workspace.query().whereIn('slug', candidates).pluck('slug')) as unknown as string[]);

            suggestions = [...suggestions, ...candidates.filter((slug) => !taken.includes(slug))];
        }

        return suggestions.slice(0, count);
    }

    private candidatesFor(base: string, attempt: number): string[] {
        const friendly = attempt === 0 ? ['hq', 'team', 'labs', 'ops', 'cloud'] : [];

        const numbered = [1, 2, 3, 4].map(() => String(randomInt(10 ** (attempt + 1), 10 ** (attempt + 2) - 1)));

        return [...friendly, ...(attempt === 0 ? [now().format('Y')] : []), ...numbered].map((suffix) => this.withSuffix(base, suffix));
    }

    private withSuffix(base: string, suffix: string): string {
        const room = WorkspaceSlugs.MAX_LENGTH - suffix.length - 1;

        return trimDashes(base.slice(0, Math.max(room, 0))) + '-' + suffix;
    }

    private baseFrom(name: string, email: string): string {
        let base = this.normalize(name);

        if (Buffer.byteLength(base) < WorkspaceSlugs.MIN_LENGTH) {
            base = this.normalize(Str.before(email, '@'));
        }

        if (Buffer.byteLength(base) < WorkspaceSlugs.MIN_LENGTH || WorkspaceSlugs.RESERVED.includes(base)) {
            base = trimDashes(base + '-workspace');
        }

        return base;
    }

    private randomSlug(): string {
        return 'workspace-' + Str.lower(Str.random(8));
    }
}

/** Collection::join($glue, $finalGlue). */
function joinWith(items: string[], glue: string, finalGlue: string): string {
    if (items.length <= 1) return items.join('');
    return items.slice(0, -1).join(glue) + finalGlue + items[items.length - 1];
}

/** app(WorkspaceSlugs::class). */
export function workspaceSlugs(): WorkspaceSlugs {
    return new WorkspaceSlugs();
}
