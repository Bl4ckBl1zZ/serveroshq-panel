/**
 * App\Support\Code\NeedsLook (app/Support/Code/NeedsLook.php): the parts of a workspace its
 * files can't describe faithfully, from what the machines report and how the apps were
 * deployed. Each one is also written as a comment in its file.
 */
import { __ } from '@/server/laravel/translator';
import type { Machine } from '@/server/models/Machine';
import type { Project } from '@/server/models/Project';
import { Previews } from '@/server/support/Projects/Previews';
import { WorkspaceExport } from './WorkspaceExport';

export interface NeedsLookItem {
    title: string;
    body: string;
    icon: string;
    path: string;
    comment: string[];
}

type Service = Record<string, unknown>;

const UNKNOWN_KINDS = ['', 'other', 'unknown'];

const details = (service: Service): Record<string, unknown> =>
    service.details !== null && typeof service.details === 'object' ? (service.details as Record<string, unknown>) : {};

const blank = (value: unknown): boolean => value === null || value === undefined || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0);

function names(services: Service[]): string[] {
    return [...new Set(services.map((service) => String(service.label || (service.name ?? service.key))))];
}

function join(list: string[]): string {
    if (list.length > 4) return `${list.slice(0, 3).join(', ')} and ${list.length - 3} more`;

    return list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/** join() for a YAML comment: control characters and line breaks become spaces, so a name can't end the comment. */
function commentJoin(list: string[]): string {
    return join(list).replace(/[\x00-\x1F\x7F\x85\u2028\u2029]/g, ' ');
}

export const NeedsLook = {
    async items(machines: Machine[], machinePaths: Map<number, string>, projects: Project[], projectPaths: Record<string, string>): Promise<NeedsLookItem[]> {
        const items: NeedsLookItem[] = [];
        for (const machine of machines) {
            const path = machinePaths.get(machine.id) ?? null;
            if (path === null) continue;
            const services = await WorkspaceExport.services(machine);
            const found = services.filter((service) => (details(service).managed ?? null) !== 'true');
            if (found.length > 0) {
                const list = names(found);
                const one = found.length === 1;
                items.push({
                    title: one
                        ? __(':service on :machine isn’t managed by ServerOS', { service: list[0], machine: machine.name })
                        : __(':count services on :machine aren’t managed by ServerOS', { count: String(found.length), machine: machine.name }),
                    body: one
                        ? __('ServerOS found it but doesn’t control it, so :path only lists it.', { path })
                        : __('ServerOS found :names but doesn’t control them, so :path only lists them.', { names: join(list), path }),
                    icon: 'machines-fill',
                    path,
                    comment: [`# Needs a look: ServerOS found ${commentJoin(list)} but doesn’t control ${one ? 'it' : 'them'}, so this file only lists ${one ? 'it' : 'them'}.`],
                });
            }

            const unknown = services.filter(
                (service) =>
                    (details(service).managed ?? null) === 'true' &&
                    UNKNOWN_KINDS.includes(String(service.kind ?? '').toLowerCase()) &&
                    blank(details(service).image ?? null),
            );
            if (unknown.length > 0) {
                const list = names(unknown);
                const one = unknown.length === 1;
                items.push({
                    title: one
                        ? __('We can’t tell what :service on :machine is', { service: list[0], machine: machine.name })
                        : __('We can’t tell what :count services on :machine are', { count: String(unknown.length), machine: machine.name }),
                    body: one ? __(':path only says how it runs, not what it is.', { path }) : __(':path only says how :names run, not what they are.', { names: join(list), path }),
                    icon: 'circle-help',
                    path,
                    comment: [`# Needs a look: this file only says how ${commentJoin(list)} ${one ? 'runs' : 'run'}, not what ${one ? 'it is' : 'they are'}.`],
                });
            }
        }

        for (const project of projects) {
            const path = projectPaths[project.uid] ?? null;
            if (path === null) continue;
            const apps: string[] = [];
            for (const app of WorkspaceExport.apps(project)) {
                if (Previews.repoOf(await WorkspaceExport.spec(app)) === null) apps.push(app.name);
            }
            if (apps.length === 0) continue;
            const one = apps.length === 1;
            items.push({
                title: one
                    ? __(':app in :project has no repository', { app: apps[0], project: project.name })
                    : __(':count apps in :project have no repository', { count: String(apps.length), project: project.name }),
                body: one
                    ? __('It wasn’t deployed from a GitHub repository, so :path can’t say where its code comes from.', { path })
                    : __(':names weren’t deployed from a GitHub repository, so :path can’t say where their code comes from.', { names: join(apps), path }),
                icon: 'branch-fill',
                path,
                comment: [`# Needs a look: ${commentJoin(apps)} ${one ? 'wasn’t' : 'weren’t'} deployed from a GitHub repository, so this file can’t say where ${one ? 'its' : 'their'} code comes from.`],
            });
        }

        return items;
    },

    /** Comment lines to add to each file, by path. */
    notes(items: NeedsLookItem[]): Record<string, string[]> {
        const notes: Record<string, string[]> = {};
        for (const item of items) notes[item.path] = [...(notes[item.path] ?? []), ...item.comment];

        return notes;
    },
};
