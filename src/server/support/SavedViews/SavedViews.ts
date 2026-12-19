/**
 * App\Support\SavedViews\SavedViews (app/Support/SavedViews/SavedViews.php): the filters each
 * list page can save as a view, their rules, and the props a page gets.
 */
import { route } from '@/server/http/router';
import type { Request } from '@/server/http/Request';
import { Rule } from '@/server/laravel/validation';
import { SavedView } from '@/server/models/SavedView';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';

type Field = { type: 'text'; max: number } | { type: 'list'; in: string[] | null; max: number } | { type: 'choice'; in: string[]; default: string };

const PAGES: Record<string, { route: string; filters: Record<string, Field> }> = {
    machines: {
        route: 'workspace.machines.index',
        filters: {
            q: { type: 'text', max: 200 },
            env: { type: 'choice', in: ['all', 'production', 'staging', 'development'], default: 'all' },
            provider: { type: 'text', max: 255 },
            region: { type: 'text', max: 255 },
            tier: { type: 'text', max: 255 },
            tags: { type: 'list', in: null, max: 20 },
            match: { type: 'choice', in: ['any', 'all'], default: 'any' },
            group: { type: 'text', max: 106 },
            sort: { type: 'choice', in: ['cpu', 'memory', 'name'], default: 'cpu' },
        },
    },
    projects: {
        route: 'workspace.projects.index',
        filters: {
            q: { type: 'text', max: 200 },
            status: { type: 'list', in: ['live', 'deploying', 'pending', 'down', 'stopped'], max: 20 },
            machines: { type: 'list', in: null, max: 255 },
            sort: { type: 'choice', in: ['newest', 'updated', 'name', 'status'], default: 'newest' },
            env: { type: 'text', max: 40 },
            tags: { type: 'list', in: null, max: 20 },
            match: { type: 'choice', in: ['any', 'all'], default: 'any' },
        },
    },
};

const LIST_MAX = 50;

export type SavedViewFilters = Record<string, string | string[] | null>;

/** PHP sort(SORT_STRING) of unique strings. */
function strings(value: unknown, allowed: string[] | null): string[] {
    const list = Array.isArray(value) ? value : value !== null && typeof value === 'object' ? Object.values(value) : [];
    const kept = list.filter((item): item is string => typeof item === 'string' && item !== '' && (allowed === null || allowed.includes(item)));
    return [...new Set(kept)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export const SavedViews = {
    NAME_MAX: 60,

    pages(): string[] {
        return Object.keys(PAGES);
    },

    rules(workspace: Workspace, page: string, required = true): Record<string, unknown[]> {
        const fields = PAGES[page].filters;
        const rules: Record<string, unknown[]> = { filters: [required ? 'present' : 'sometimes', `array:${Object.keys(fields).join(',')}`] };

        for (const [key, field] of Object.entries(fields)) {
            if (field.type === 'text') rules[`filters.${key}`] = ['nullable', 'string', `max:${field.max}`];
            else if (field.type === 'list') rules[`filters.${key}`] = ['nullable', 'array', `max:${LIST_MAX}`];
            else rules[`filters.${key}`] = ['nullable', 'string', Rule.in(field.in)];
            if (field.type === 'list') {
                rules[`filters.${key}.*`] = ['string', `max:${field.max}`, ...(field.in === null ? [] : [Rule.in(field.in)])];
            }
        }

        if (page === 'machines') {
            rules['filters.tags.*'] = ['bail', 'string', 'regex:/^[1-9][0-9]{0,17}$/', Rule.exists('tags', 'id').where('workspace_id', workspace.id)];
            rules['filters.group'].push('regex:/^(provider|region|tier|scope:[^:]+)$/');
        }

        return rules;
    },

    normalize(page: string, filters: Record<string, unknown>): SavedViewFilters {
        const clean: SavedViewFilters = {};
        for (const [key, field] of Object.entries(PAGES[page].filters)) {
            const value = filters[key] ?? null;
            if (field.type === 'text') clean[key] = typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
            else if (field.type === 'list') clean[key] = strings(value, field.in);
            else clean[key] = typeof value === 'string' && field.in.includes(value) ? value : field.default;
        }
        return clean;
    },

    url(workspace: Workspace, view: SavedView): string {
        return route(PAGES[view.page].route, { workspace, view: view.id });
    },

    async props(req: Request, workspace: Workspace, page: string): Promise<{ savedViews: { id: number; name: string; filters: SavedViewFilters }[]; activeView: number | null }> {
        const user = req.user<User>() as User;
        const views = await SavedView.query().scope('ownedBy', workspace, user, page).orderBy('position').orderBy('id').get();
        const raw = req.queryParam<unknown>('view', null);
        // filter_var($value, FILTER_VALIDATE_INT): an optionally signed decimal integer, surrounding whitespace allowed.
        const asked = typeof raw === 'string' && /^\s*[+-]?(0|[1-9]\d*)\s*$/.test(raw) ? Number(raw.trim()) : null;

        return {
            savedViews: views.map((view) => ({
                id: view.id,
                name: view.name,
                filters: SavedViews.normalize(page, (view.filters ?? {}) as Record<string, unknown>),
            })),
            activeView: asked !== null && views.some((view) => view.id === asked) ? asked : null,
        };
    },
};
