/**
 * App\Scim\ScimPatch (app/Scim/ScimPatch.php): applies a SCIM PATCH (RFC 7644 §3.5.2) to a
 * resource: add, replace and remove, with a path or with an object of attributes, in every
 * shape Okta, Entra ID and the rest send (`"op": "Replace"`, dotted names in a value object,
 * extension URNs as paths or keys). Read-only attributes are skipped; `required` ones can't be
 * removed.
 *
 *   ScimPatch.apply(user, { Operations: [{ op: 'replace', path: 'name.givenName', value: 'Ada' }] }, ['userName']);
 */
import { Scim } from './Scim';
import { ScimException } from './ScimException';
import { ScimFilter, type ScimFilterNode } from './ScimFilter';
import { ScimPath } from './ScimPath';
import { copy, identical, isArray, isAssoc, isEmptyArray, isList, isObject, isScalar, listOf, phpString, type ScimObject } from './php';

const READ_ONLY = ['id', 'meta', 'schemas', 'groups'];

export const ScimPatch = {
    phpClass: 'App\\Scim\\ScimPatch',

    apply(resource: ScimObject, body: ScimObject, required: string[] = []): ScimObject {
        resource = copy(resource);
        const operations = ScimFilter.get(body, 'Operations');
        if (!Array.isArray(operations) || operations.length === 0) {
            throw ScimException.invalidSyntax('A PATCH needs Operations: a list of add, replace and remove operations.');
        }

        operations.forEach((operation, n) => {
            if (!isArray(operation)) throw ScimException.invalidSyntax(`Operation ${n} isn't an object.`);
            const raw = ScimFilter.get(operation, 'op');
            const op = phpString(isScalar(raw) ? raw : '').trim().toLowerCase();
            if (!['add', 'replace', 'remove'].includes(op)) throw ScimException.invalidSyntax(`Operation ${n} has no op SCIM knows. Use add, replace or remove.`);
            const path = ScimFilter.get(operation, 'path');
            const hasValue = ScimFilter.key(operation, 'value') !== null;
            const value = ScimFilter.get(operation, 'value');

            if (path === null || path === undefined || path === '') {
                if (op === 'remove') throw ScimException.noTarget(`Operation ${n} removes without a path. Say which attribute to remove.`);
                if (!isArray(value) || (Array.isArray(value) && value.length > 0)) {
                    throw ScimException.invalidValue(`Operation ${n} has no path, so its value has to be an object of attributes.`);
                }
                for (const [name, attributeValue] of Object.entries(isObject(value) ? value : {})) {
                    resource = applyNamed(resource, name, attributeValue, op);
                }

                return;
            }

            if (typeof path !== 'string') throw ScimException.invalidPath(`Operation ${n} has a path that isn't a string.`);
            if (op !== 'remove' && !hasValue) throw ScimException.invalidValue(`Operation ${n} needs a value.`);
            if (isSchemaUrn(path) && !ScimPath.isCore(path)) {
                if (op === 'remove') {
                    delete resource[ScimFilter.key(resource, path) ?? path];
                } else if (isAssoc(value)) {
                    resource = applyNamed(resource, path, value, op);
                } else {
                    throw ScimException.invalidValue(`Operation ${n} needs an object of the extension's attributes.`);
                }

                return;
            }
            const parsed = ScimPath.parse(path);
            if (readOnly(parsed)) return;
            if (op === 'remove' && parsed.sub === null && parsed.filter === null && required.some((name) => parsed.is(name))) {
                throw new ScimException(400, `${parsed.attr} is required, so it can't be removed.`, 'mutability');
            }
            resource = at(resource, parsed, value, op);
        });

        return resource;
    },
};

function applyNamed(resource: ScimObject, name: string, value: unknown, op: string): ScimObject {
    if (isSchemaUrn(name) && isAssoc(value)) {
        for (const [sub, subValue] of Object.entries(value)) {
            resource = applyNamed(resource, ScimPath.isCore(name) ? sub : `${name}:${sub}`, subValue, op);
        }

        return resource;
    }

    const path = ScimPath.parse(name);

    return readOnly(path) ? resource : at(resource, path, value, op);
}

function isSchemaUrn(name: string): boolean {
    if (!name.toLowerCase().startsWith('urn:')) return false;
    if ([Scim.USER, Scim.GROUP, Scim.ENTERPRISE_USER].some((urn) => urn.toLowerCase() === name.toLowerCase())) return true;
    const last = name.slice(name.lastIndexOf(':') + 1);

    return ['user', 'group'].includes(last.toLowerCase());
}

function readOnly(path: ScimPath): boolean {
    return path.schema === null && READ_ONLY.includes(path.attr.toLowerCase());
}

function at(resource: ScimObject, path: ScimPath, value: unknown, op: string): ScimObject {
    if (path.schema === null) return within(resource, path, value, op);

    const key = ScimFilter.key(resource, path.schema) ?? path.schema;
    const current = resource[key];
    const extension = within(isObject(current) ? current : {}, path, value, op);
    if (isEmptyArray(extension)) delete resource[key];
    else resource[key] = extension;

    return resource;
}

/** ScimPatch::in. */
function within(container: ScimObject, path: ScimPath, value: unknown, op: string): ScimObject {
    const key = ScimFilter.key(container, path.attr) ?? path.attr;
    const current = container[key] ?? null;

    if (path.filter !== null) {
        const items = filtered(isArray(current) ? (isList(current) ? listOf(current) : [current]) : [], path, value, op);
        if (items.length === 0) delete container[key];
        else container[key] = items;

        return container;
    }

    if (path.sub !== null) {
        const changed = sub(current, path.sub, value, op);
        if (changed === null || isEmptyArray(changed)) delete container[key];
        else container[key] = changed;

        return container;
    }

    if (op === 'remove') {
        if (value !== null && isArray(current) && isList(current)) {
            const remove = isArray(value) && isList(value) ? listOf(value) : [value];
            const kept = listOf(current).filter((item) => indexOf(item, remove) === null);
            if (kept.length === 0) delete container[key];
            else container[key] = kept;

            return container;
        }
        delete container[key];

        return container;
    }

    if (op === 'add' && Array.isArray(current) && current.length > 0) {
        const list = [...current];
        for (const item of isArray(value) && isList(value) ? listOf(value) : [value]) {
            const found = indexOf(item, list);
            if (found === null) list.push(item);
            else list[found] = isObject(item) && isObject(list[found]) ? merge(list[found] as ScimObject, item) : item;
        }
        container[key] = list;

        return container;
    }

    if (isAssoc(value) && isAssoc(current)) {
        container[key] = merge(current, value);

        return container;
    }

    container[key] = value;

    return container;
}

function filtered(items: unknown[], path: ScimPath, value: unknown, op: string): unknown[] {
    const filter = path.filter as ScimFilterNode;
    let matched = false;
    const out: unknown[] = [];
    for (const item of items) {
        if (!isArray(item) || !ScimFilter.matches(filter, item)) {
            out.push(item);
            continue;
        }
        matched = true;
        if (op === 'remove') {
            if (path.filterSub === null) continue;
            const subKey = ScimFilter.key(item, path.filterSub);
            if (subKey !== null && isObject(item)) {
                const rest = { ...item };
                delete rest[subKey];
                out.push(rest);
            } else {
                out.push(item);
            }
            continue;
        }
        out.push(into(isObject(item) ? item : {}, path, value));
    }

    if (!matched && op !== 'remove') {
        const item: ScimObject = {};
        for (const [name, equals] of Object.entries(ScimFilter.equalities(filter))) {
            if (!name.includes('.')) item[name] = equals;
        }
        out.push(into(item, path, value));
    }

    return out;
}

function into(item: ScimObject, path: ScimPath, value: unknown): ScimObject {
    if (path.filterSub !== null) {
        return { ...item, [ScimFilter.key(item, path.filterSub) ?? path.filterSub]: value };
    }
    if (!isAssoc(value)) throw ScimException.invalidValue(`A value for ${path.attr}[…] has to be an object of its sub-attributes.`);

    return merge(item, value);
}

function sub(current: unknown, name: string, value: unknown, op: string): unknown {
    if (Array.isArray(current) && current.length > 0) {
        if (op === 'remove') {
            return current.map((item) => {
                const key = ScimFilter.key(item, name);
                if (!isObject(item) || key === null) return item;
                const rest = { ...item };
                delete rest[key];
                return rest;
            });
        }
        let index = current.findIndex((item) => isArray(item) && Scim.bool(ScimFilter.get(item, 'primary'), false));
        if (index === -1) index = 0;
        const list = [...current];
        const item: ScimObject = isObject(list[index]) ? { ...(list[index] as ScimObject) } : {};
        item[ScimFilter.key(item, name) ?? name] = value;
        list[index] = item;

        return list;
    }

    const object: ScimObject = isObject(current) ? { ...current } : {};
    const key = ScimFilter.key(object, name) ?? name;
    if (op === 'remove') delete object[key];
    else object[key] = value;

    return object;
}

function indexOf(item: unknown, list: unknown[]): number | null {
    const want = valueOf(item);
    for (let i = 0; i < list.length; i++) {
        if (want !== null ? valueOf(list[i]) === want : identical(list[i], item)) return i;
    }

    return null;
}

function valueOf(item: unknown): string | null {
    const value = isArray(item) ? ScimFilter.get(item, 'value') : item;

    return isScalar(value) ? phpString(value).toLowerCase() : null;
}

function merge(into: ScimObject, from: ScimObject): ScimObject {
    const out = { ...into };
    for (const [name, value] of Object.entries(from)) out[ScimFilter.key(out, name) ?? name] = value;

    return out;
}
