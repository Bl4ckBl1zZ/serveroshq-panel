/**
 * App\Support\Code\CodePlan (app/Support/Code/CodePlan.php): what a pull request would change,
 * as sentences: its files compared, key by key, with the workspace written out as it runs now.
 * Symfony's YAML parser is js-yaml here; Yaml::dump($value, 0) is inlineYaml().
 */
import yaml from 'js-yaml';
import { __ } from '@/server/laravel/translator';
import type { Machine } from '@/server/models/Machine';
import { looseEquals } from '@/server/support/Integrations/php';
import { isNumeric } from '@/server/support/Projects/ProjectLinks';
import { Diffs, type DiffLine } from './Diffs';

export interface MachineRef {
    id: number;
    name: string;
    provider: string | null;
}

export interface Change {
    id: string;
    op: string;
    logo: string | null;
    icon: string;
    title: string;
    file: string;
    path: string;
    machine: MachineRef | null;
    risk: { tone: string; label: string } | null;
    diff: DiffLine[];
}

interface Context {
    file: string;
    kind: string;
    subject: string | null;
    old: string[] | null;
    new: string[] | null;
}

type Bag = Record<string, unknown>;

const DATA_KEYS = ['template', 'backups', 'volume', 'volumes'];

/** is_array() on parsed YAML. */
const isArr = (value: unknown): value is Bag | unknown[] => value !== null && typeof value === 'object';

/** array_is_list(): a JS array, or an empty map (PHP's []). */
const isList = (value: unknown): boolean => Array.isArray(value) || (isArr(value) && Object.keys(value).length === 0);

/** A non-empty array that isn't a list. */
const isMap = (value: unknown): boolean => isArr(value) && !Array.isArray(value) && Object.keys(value).length > 0;

const toRecord = (value: unknown): Bag => (Array.isArray(value) ? Object.fromEntries(value.map((v, i) => [String(i), v])) : isArr(value) ? (value as Bag) : {});

const toList = (value: unknown): unknown[] => (Array.isArray(value) ? value : isArr(value) ? Object.values(value as Bag) : []);

const has = (record: Bag, key: string): boolean => Object.prototype.hasOwnProperty.call(record, key);

const isScalar = (value: unknown): boolean => typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';

function gettype(value: unknown): string {
    if (value === null || value === undefined) return 'NULL';
    if (typeof value === 'boolean') return 'boolean';
    if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'double';
    if (typeof value === 'string') return 'string';

    return 'array';
}

/** (string) of a scalar the way PHP writes it. */
function phpString(value: unknown): string {
    if (value === true) return '1';
    if (value === false || value === null || value === undefined) return '';

    return String(value);
}

const text = (value: unknown): string | null => (isScalar(value) && phpString(value) !== '' ? phpString(value) : null);

/** Symfony's Inline::dump for one scalar. */
function inlineScalar(value: unknown): string {
    if (value === null || value === undefined) return 'null';
    if (value === true) return 'true';
    if (value === false) return 'false';
    if (typeof value === 'number') return Number.isInteger(value) ? String(value) : String(value);
    const s = String(value);
    if (s === '') return "''";
    if (/[\x00-\x08\x0b-\x1f\x7f\n\r\t]/.test(s)) return JSON.stringify(s);
    const quote =
        isNumeric(s) ||
        ['null', '~', 'true', 'false'].includes(s.toLowerCase()) ||
        /^[-?:,[\]{}#&*!|>'"%@`\s]/.test(s) ||
        /\s$/.test(s) ||
        s.includes(': ') ||
        s.includes(' #') ||
        /[,[\]{}]/.test(s) ||
        s.endsWith(':');

    return quote ? `'${s.replaceAll("'", "''")}'` : s;
}

/** Yaml::dump($value, 0): everything inline. */
function inlineYaml(value: unknown): string {
    if (!isArr(value)) return inlineScalar(value);
    if (isList(value)) return '[' + toList(value).map(inlineYaml).join(', ') + ']';

    return '{ ' + Object.entries(value as Bag).map(([k, v]) => `${inlineScalar(k)}: ${inlineYaml(v)}`).join(', ') + ' }';
}

function inline(value: unknown): string {
    const out = typeof value === 'boolean' ? (value ? 'true' : 'false') : value === null || value === undefined ? 'null' : isScalar(value) ? String(value) : inlineYaml(value).trim();
    const chars = Array.from(out);

    return chars.length > 60 ? chars.slice(0, 59).join('') + '…' : out;
}

function same(a: unknown, b: unknown): boolean {
    return isArr(a) && isArr(b) ? looseEquals(a, b) : inline(a) === inline(b) && gettype(a) === gettype(b);
}

function flatten(values: Bag, prefix = ''): Record<string, string> {
    let flat: Record<string, string> = {};
    for (const [k, value] of Object.entries(values)) {
        const path = prefix + k;
        if (isArr(value) && !isList(value)) flat = { ...flat, ...flatten(value as Bag, path + '.') };
        else flat[path] = inline(value);
    }

    return flat;
}

function lines(content: string): string[] {
    return content.replaceAll('\r\n', '\n').replace(/\n+$/, '').split('\n');
}

function parse(source: string[]): Bag | unknown[] | null {
    let parsed: unknown;
    try {
        parsed = yaml.load(source.join('\n'));
    } catch {
        return null;
    }
    if (parsed === null || parsed === undefined) return {};
    if (!isArr(parsed) || expandedSize(parsed, new Map(), new Set()) > MAX_EXPANDED) return null;

    return parsed;
}

/** How big a parsed file is once its aliases are spelled out; aliases share one object, so nested ones can grow it exponentially. */
const MAX_EXPANDED = 1_000_000;

function expandedSize(value: unknown, sizes: Map<object, number>, open: Set<object>): number {
    if (typeof value === 'string') return 1 + value.length;
    if (value === null || typeof value !== 'object') return 1;
    const known = sizes.get(value);
    if (known !== undefined) return known;
    if (open.has(value)) return Infinity;
    open.add(value);
    let size = 1;
    for (const [key, child] of Object.entries(value)) {
        size += key.length + expandedSize(child, sizes, open);
        if (size > MAX_EXPANDED) break;
    }
    open.delete(value);
    sizes.set(value, size);

    return size;
}

function basenameWithoutExtension(path: string): string {
    const base = path.split('/').pop() ?? path;
    const dot = base.lastIndexOf('.');

    return dot > 0 ? base.slice(0, dot) : base;
}

function kindOf(path: string): string {
    if (path.startsWith('machines/')) return 'machine';
    if (path.startsWith('projects/')) return 'project';

    return basenameWithoutExtension(path);
}

function subjectOf(path: string, values: Bag): string | null {
    switch (kindOf(path)) {
        case 'machine':
            return text(values.machine ?? null) ?? basenameWithoutExtension(path);
        case 'project':
            return text(values.project ?? null) ?? basenameWithoutExtension(path);
        default:
            return null;
    }
}

function what(a: unknown, b: unknown): string {
    if (!isArr(a) || !isArr(b)) return __('set it to :value', { value: inline(b) });
    const before = flatten(toRecord(a));
    const after = flatten(toRecord(b));
    let parts: string[] = [];
    for (const [path, value] of Object.entries(after)) {
        if (!has(before, path)) parts.push(Array.from(value).length > 24 ? __('add :key', { key: path }) : __('set :key to :value', { key: path, value }));
        else if (before[path] !== value) parts.push(__('set :key to :value', { key: path, value }));
    }
    for (const path of Object.keys(before)) {
        if (!has(after, path)) parts.push(__('remove :key', { key: path }));
    }
    if (parts.length > 3) parts = [...parts.slice(0, 2), __(':count more', { count: String(parts.length - 2) })];

    return parts.join(', ');
}

function risk(context: Context, op: string, key: string, name: string | null, a: unknown, b: unknown): { tone: string; label: string } | null {
    if (key !== 'services' || name === null || !isArr(a)) return null;
    const before = toRecord(a);
    if (op === 'remove' && DATA_KEYS.some((dataKey) => has(before, dataKey))) return { tone: 'red', label: __('Holds data') };
    if (op === 'change' && context.kind === 'project' && isArr(b)) {
        const after = toRecord(b);
        const set = (record: Bag, k: string) => record[k] !== null && record[k] !== undefined;
        if (set(before, 'from') || set(after, 'from') || set(before, 'env') || set(after, 'env')) {
            return { tone: 'amber', label: __('Restarts :service', { service: name }) };
        }
    }

    return null;
}

function logo(name: string | null, value: Bag): string | null {
    const image = text(value.image ?? null);
    const template = text(value.template ?? null);
    if (template !== null) return template;
    if (image !== null) {
        const before = image.includes(':') ? image.slice(0, image.indexOf(':')) : image;

        return before.includes('/') ? before.slice(before.lastIndexOf('/') + 1) : before;
    }

    return name;
}

export class CodePlan {
    private readonly machines = new Map<string, Machine>();

    private readonly changes: Change[] = [];

    private constructor(machines: Machine[]) {
        for (const machine of machines) this.machines.set(machine.name.toLowerCase(), machine);
    }

    /**
     * @param live the files as the workspace runs now, by path
     * @param proposed the pull request's files by path in the folder, null content when it deletes one
     */
    static make(live: Record<string, string[]>, proposed: { path: string; content: string | null }[], machines: Machine[]): { changes: Change[]; unreadable: string[] } {
        const plan = new CodePlan(machines);
        const unreadable: string[] = [];
        for (const file of proposed) {
            const old = live[file.path] ?? null;
            const next = file.content === null ? null : lines(file.content);
            if (old === null && next === null) continue;
            const before = old === null ? null : parse(old);
            const after = next === null ? null : parse(next);
            if ((old !== null && before === null) || (next !== null && after === null)) {
                unreadable.push(file.path);
                continue;
            }
            const context: Context = { file: file.path, kind: kindOf(file.path), subject: subjectOf(file.path, toRecord(after ?? before)), old, new: next };
            if (before === null || after === null) plan.wholeFile(context, toRecord(before ?? after));
            else plan.compare(context, toRecord(before), toRecord(after));
        }

        return { changes: plan.changes, unreadable };
    }

    private wholeFile(context: Context, values: Bag): void {
        const op = context.old === null ? 'add' : 'remove';
        const name = context.subject ?? context.file;
        let title: string;
        if (context.kind === 'machine') title = op === 'add' ? __('Add the machine :name', { name }) : __('Remove the machine :name', { name });
        else if (context.kind === 'project') title = op === 'add' ? __('Add the project :name', { name }) : __('Remove the project :name', { name });
        else title = op === 'add' ? __('Add :file', { file: context.file }) : __('Remove :file', { file: context.file });
        const holdsData = op === 'remove' && toList(values.services ?? []).some((service) => isArr(service) && DATA_KEYS.some((k) => has(toRecord(service), k)));
        const content = context.new ?? context.old ?? [];
        const machine = context.kind === 'machine' ? this.machine(context.subject) : null;

        this.changes.push({
            id: 'c' + this.changes.length,
            op,
            logo: context.kind === 'machine' && typeof values.provider === 'string' ? values.provider : null,
            icon: context.kind === 'machine' ? 'machines-fill' : context.kind === 'project' ? 'projects-fill' : 'file-fill',
            title,
            file: context.file,
            path: '',
            machine: machine === null ? null : { id: machine.id, name: machine.name, provider: machine.provider ?? null },
            risk: holdsData ? { tone: 'red', label: __('Holds data') } : null,
            diff: op === 'add' ? Diffs.between([], 0, content, 0) : Diffs.between(content, 0, [], 0),
        });
    }

    private compare(context: Context, before: Bag, after: Bag): void {
        for (const key of [...new Set([...Object.keys(after), ...Object.keys(before)])]) {
            const had = has(before, key);
            const hasNow = has(after, key);
            let a = before[key] ?? null;
            let b = after[key] ?? null;
            if (had && hasNow && same(a, b)) continue;

            if (isMap(a) || isMap(b)) {
                a = isArr(a) ? toRecord(a) : {};
                b = isArr(b) ? toRecord(b) : {};
                const ra = a as Bag;
                const rb = b as Bag;
                for (const child of [...new Set([...Object.keys(rb), ...Object.keys(ra)])]) {
                    const inA = has(ra, child);
                    const inB = has(rb, child);
                    if (inA && inB && same(ra[child], rb[child])) continue;
                    this.add(context, inA ? (inB ? 'change' : 'remove') : 'add', key, child, [key, child], [key, child], ra[child] ?? null, rb[child] ?? null);
                }
                continue;
            }

            if ((isArr(a) && isList(a)) || (isArr(b) && isList(b))) {
                this.compareList(context, key, isArr(a) ? toList(a) : [], isArr(b) ? toList(b) : []);
                continue;
            }

            this.add(context, had ? (hasNow ? 'change' : 'remove') : 'add', key, null, [key], [key], a, b);
        }
    }

    private compareList(context: Context, key: string, a: unknown[], b: unknown[]): void {
        const named = (items: unknown[]) => items.length > 0 && items.every((item) => isArr(item) && isScalar(toRecord(item).name ?? null));
        if (named(a) || named(b)) {
            const index = (items: unknown[]) => {
                const map = new Map<string, number>();
                items.forEach((item, i) => map.set(isArr(item) ? phpString(toRecord(item).name ?? i) : String(i), i));
                return map;
            };
            const old = index(a);
            const next = index(b);
            for (const [name, i] of next) {
                if (!old.has(name)) this.add(context, 'add', key, name, [], [key, i], null, b[i]);
                else if (!same(a[old.get(name)!], b[i])) this.add(context, 'change', key, name, [key, old.get(name)!], [key, i], a[old.get(name)!], b[i]);
            }
            for (const [name, i] of old) {
                if (!next.has(name)) this.add(context, 'remove', key, name, [key, i], [], a[i], null);
            }

            return;
        }

        const old = a.map(inline);
        const next = b.map(inline);
        next.forEach((item, i) => {
            if (!old.includes(item)) this.add(context, 'add', key, item, [], [key, i], null, b[i]);
        });
        old.forEach((item, i) => {
            if (!next.includes(item)) this.add(context, 'remove', key, item, [key, i], [], a[i], null);
        });
    }

    private add(context: Context, op: string, key: string, name: string | null, oldPath: (string | number)[], newPath: (string | number)[], a: unknown, b: unknown): void {
        const listed = newPath[1] ?? oldPath[1] ?? null;
        let machine: Machine | null = null;
        if (context.kind === 'machine') machine = this.machine(context.subject);
        else if (key === 'services') machine = this.machine(text(isArr(b) ? toRecord(b).machine : null) ?? text(isArr(a) ? toRecord(a).machine : null));
        else if (context.kind === 'backups' && key === 'machines') machine = this.machine(name);
        const old = op === 'add' ? null : context.old === null ? null : Diffs.block(context.old, oldPath);
        const next = op === 'remove' ? null : context.new === null ? null : Diffs.block(context.new, newPath);
        const value = isArr(b) ? toRecord(b) : isArr(a) ? toRecord(a) : {};
        const icons: Record<string, string> = {
            services: 'package-fill',
            monitors: 'monitors-fill',
            policies: 'setup-fill',
            destinations: 'database-fill',
            machines: 'database-fill',
            backups: 'database-fill',
        };

        this.changes.push({
            id: 'c' + this.changes.length,
            op,
            logo: key === 'services' ? logo(name, value) : null,
            icon: icons[key] ?? 'file-fill',
            title: this.title(context, op, key, name, a, b, machine?.name ?? null),
            file: context.file,
            path: key + (name === null ? '' : typeof listed === 'number' ? `[${listed}]` : `.${name}`),
            machine: machine === null ? null : { id: machine.id, name: machine.name, provider: machine.provider ?? null },
            risk: risk(context, op, key, name, a, b),
            diff: Diffs.between(old?.lines ?? [], old?.start ?? 0, next?.lines ?? [], next?.start ?? 0),
        });
    }

    private title(context: Context, op: string, key: string, name: string | null, a: unknown, b: unknown, machine: string | null): string {
        const value = inline(b);

        if (name === null) {
            const where = context.subject;
            if (op === 'remove') return where === null ? __('Remove :key from :file', { key, file: context.file }) : __('Remove :key from :subject', { key, subject: where });

            return where === null ? __('Set :key to :value in :file', { key, value, file: context.file }) : __('Set :key of :subject to :value', { key, subject: where, value });
        }

        if (key === 'services' && op === 'add') return machine === null ? __('Add :service', { service: name }) : __('Add :service on :machine', { service: name, machine });
        if (key === 'services' && op === 'remove') return machine === null ? __('Remove :service', { service: name }) : __('Remove :service from :machine', { service: name, machine });
        if (key === 'services') {
            return context.kind === 'machine' && machine !== null
                ? __('Change :service on :machine: :what', { service: name, machine, what: what(a, b) })
                : __('Change :service: :what', { service: name, what: what(a, b) });
        }
        if (key === 'monitors' && !isArr(a ?? b)) return op === 'add' ? __('Add a monitor for :address', { address: name }) : __('Remove the monitor for :address', { address: name });
        if (key === 'monitors') {
            if (op === 'add') return __('Add the :name monitor', { name });
            if (op === 'remove') return __('Remove the :name monitor', { name });
            return __('Change the :name monitor: :what', { name, what: what(a, b) });
        }
        if (key === 'policies') {
            if (op === 'add') return __('Add the :name policy', { name });
            if (op === 'remove') return __('Remove the :name policy', { name });
            return __('Change the :name policy: :what', { name, what: what(a, b) });
        }
        if (key === 'destinations') {
            if (op === 'add') return __('Add the :name backup destination', { name });
            if (op === 'remove') return __('Remove the :name backup destination', { name });
            return __('Change the :name backup destination: :what', { name, what: what(a, b) });
        }
        if (context.kind === 'backups' && key === 'machines') {
            return op === 'remove' ? __('Remove the backup setting for :machine', { machine: name }) : __('Set backups for :machine to :value', { machine: name, value });
        }
        if (key === 'include') return op === 'add' ? __('Include :item', { item: name }) : __('Stop including :item', { item: name });
        if (op === 'add') return __('Add :item to :key', { item: name, key });
        if (op === 'remove') return __('Remove :item from :key', { item: name, key });

        return __('Change :item in :key: :what', { item: name, key, what: what(a, b) });
    }

    private machine(name: string | null): Machine | null {
        return name === null ? null : (this.machines.get(name.toLowerCase()) ?? null);
    }
}
