/**
 * App\Scim\ScimPath (app/Scim/ScimPath.php): an attribute path as SCIM writes it in PATCH
 * operations and filters (RFC 7644 §3.5.2): `name.givenName`, `emails[type eq "work"].value`,
 * `urn:...:enterprise:2.0:User:manager.value`. Core schema URNs drop to a plain path.
 */
import { Scim } from './Scim';
import { ScimException } from './ScimException';
import { ScimFilter, type ScimFilterNode } from './ScimFilter';

const NAME = /^[A-Za-z$][\w$-]*$/;

export class ScimPath {
    static phpClass = 'App\\Scim\\ScimPath';

    static readonly CORE = [Scim.USER, Scim.GROUP];

    constructor(
        readonly schema: string | null,
        readonly attr: string,
        readonly sub: string | null = null,
        readonly filter: ScimFilterNode | null = null,
        readonly filterSub: string | null = null,
    ) {}

    static parse(path: string): ScimPath {
        path = path.trim();
        if (path === '') throw ScimException.invalidPath('The path is empty.');

        const open = path.indexOf('[');
        if (open === -1) return ScimPath.fromParts(path, null, null);

        const close = path.lastIndexOf(']');
        if (close === -1 || close < open) throw ScimException.invalidPath(`The path ${path} has a [ without a ].`);
        const tail = path.slice(close + 1);
        if (tail !== '' && !/^\.[A-Za-z$][\w$-]*$/.test(tail)) throw ScimException.invalidPath(`The path ${path} doesn't end the way SCIM paths do.`);

        return ScimPath.fromParts(path.slice(0, open), ScimFilter.parse(path.slice(open + 1, close)), tail === '' ? null : tail.slice(1));
    }

    static fromParts(head: string, filter: ScimFilterNode | null, filterSub: string | null): ScimPath {
        head = head.trim();
        let schema: string | null = null;
        if (head.toLowerCase().startsWith('urn:')) {
            const colon = head.lastIndexOf(':');
            schema = head.slice(0, colon);
            head = head.slice(colon + 1);
            if (ScimPath.isCore(schema)) schema = null;
        }

        const dot = head.indexOf('.');
        const attr = dot === -1 ? head : head.slice(0, dot);
        const sub = dot === -1 ? null : head.slice(dot + 1);
        for (const name of [attr, sub]) {
            if (name !== null && !NAME.test(name)) throw ScimException.invalidPath(`${head} isn't an attribute name SCIM allows.`);
        }
        if (filter !== null && sub !== null) throw ScimException.invalidPath(`${head} can't have a sub-attribute before a filter.`);

        return new ScimPath(schema, attr, sub, filter, filterSub);
    }

    static isCore(schema: string): boolean {
        return ScimPath.CORE.some((core) => core.toLowerCase() === schema.toLowerCase());
    }

    is(attr: string): boolean {
        return this.schema === null && this.attr.toLowerCase() === attr.toLowerCase();
    }
}
