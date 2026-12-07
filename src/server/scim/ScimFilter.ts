/**
 * App\Scim\ScimFilter (app/Scim/ScimFilter.php): SCIM filters (RFC 7644 §3.4.2.2), parsed
 * into a tree and matched against a resource as SCIM says: attribute names and string values
 * compare without case except `id` and `externalId`, `and` binds tighter than `or`, and
 * `emails[type eq "work"].value` looks inside multi-valued attributes.
 *
 *   const node = ScimFilter.parse('userName eq "ada@acme.com" and active eq true');
 *   ScimFilter.matches(node, resource);          // true or false
 *   ScimFilter.equalityOn(node, 'userName');     // 'ada@acme.com', for narrowing a query
 *
 * get() and key() read an attribute without regard to case, as SCIM names are.
 */
import { Scim } from './Scim';
import { ScimException } from './ScimException';
import { ScimPath } from './ScimPath';
import { isArray, isEmptyArray, isList, isNumeric, isObject, listOf, phpString, strcmp, type ScimObject } from './php';

export type ScimFilterValue = string | number | boolean | null;

export type ScimFilterNode =
    | { type: 'and' | 'or'; left: ScimFilterNode; right: ScimFilterNode }
    | { type: 'not'; expr: ScimFilterNode }
    | { type: 'has' | 'pr'; path: ScimPath }
    | { type: 'cmp'; path: ScimPath; op: string; value: ScimFilterValue };

type Token = [kind: string, value: string];

const CASE_EXACT = ['id', 'externalid'];
const OPERATORS = ['eq', 'ne', 'co', 'sw', 'ew', 'gt', 'ge', 'lt', 'le'];
const SPACE = /[ \t\n\r\v\f]/;
const BRACKETS = ['(', ')', '[', ']'];

export class ScimFilter {
    static phpClass = 'App\\Scim\\ScimFilter';

    private tokens: Token[] = [];
    private at = 0;

    static parse(filter: string): ScimFilterNode {
        const parser = new ScimFilter();
        parser.tokens = ScimFilter.tokenize(filter);
        if (parser.tokens.length === 0) throw ScimException.invalidFilter('The filter is empty.');
        const node = parser.orExpression();
        const rest = parser.peek();
        if (rest !== null) throw ScimException.invalidFilter(`The filter didn't make sense after ${JSON.stringify(rest[1])}.`);

        return node;
    }

    static matches(node: ScimFilterNode, resource: unknown): boolean {
        switch (node.type) {
            case 'and':
                return ScimFilter.matches(node.left, resource) && ScimFilter.matches(node.right, resource);
            case 'or':
                return ScimFilter.matches(node.left, resource) || ScimFilter.matches(node.right, resource);
            case 'not':
                return !ScimFilter.matches(node.expr, resource);
            case 'has':
                return ScimFilter.values(node.path, resource).length > 0;
            case 'pr':
                return ScimFilter.values(node.path, resource).some((v) => v !== null && v !== '' && !isEmptyArray(v));
            default:
                return ScimFilter.compare(node, resource);
        }
    }

    /** The `attr eq value` comparisons a filter insists on (joined by `and` only), by attribute path. */
    static equalities(node: ScimFilterNode): Record<string, ScimFilterValue> {
        if (node.type === 'and') return { ...ScimFilter.equalities(node.left), ...ScimFilter.equalities(node.right) };
        if (node.type !== 'cmp' || node.op !== 'eq' || node.path.schema !== null || node.path.filter !== null) return {};

        return { [node.path.attr + (node.path.sub !== null ? '.' + node.path.sub : '')]: node.value };
    }

    static equalityOn(node: ScimFilterNode, attr: string): ScimFilterValue {
        for (const [name, value] of Object.entries(ScimFilter.equalities(node))) {
            if (name.toLowerCase() === attr.toLowerCase()) return value;
        }

        return null;
    }

    /** What a path points at in a resource, as a list (a multi-valued attribute's items, filtered). */
    static values(path: ScimPath, resource: unknown): unknown[] {
        const container = path.schema !== null ? ScimFilter.get(resource, path.schema) : resource;
        if (!isArray(container)) return [];
        const value = ScimFilter.get(container, path.attr);
        if (value === null || value === undefined) return [];
        let items: unknown[] = isList(value) ? listOf(value) : [value];

        let sub: string | null;
        if (path.filter !== null) {
            const filter = path.filter;
            items = items.filter((item) => isArray(item) && ScimFilter.matches(filter, item));
            if (path.filterSub === null) return items;
            sub = path.filterSub;
        } else {
            sub = path.sub;
        }

        if (sub === null) return items;
        const name = sub;

        return items.map((item) => (isArray(item) ? ScimFilter.get(item, name) : null)).filter((v) => v !== null && v !== undefined);
    }

    /** $data[$name], matching the name without case. */
    static get(data: unknown, name: string): unknown {
        const key = ScimFilter.key(data, name);
        return key === null ? null : (data as ScimObject)[key];
    }

    /** The key $data has for $name, matching without case, or null. */
    static key(data: unknown, name: string): string | null {
        if (!isObject(data)) return null;
        if (Object.prototype.hasOwnProperty.call(data, name)) return name;
        const lower = name.toLowerCase();
        for (const key of Object.keys(data)) {
            if (key.toLowerCase() === lower) return key;
        }

        return null;
    }

    private static compare(node: Extract<ScimFilterNode, { type: 'cmp' }>, resource: unknown): boolean {
        const path = node.path;
        const attr = (path.filterSub ?? path.sub ?? path.attr).toLowerCase();
        const exact = CASE_EXACT.includes(attr) && path.sub === null && path.filterSub === null;
        const want = node.value;
        const op = node.op;

        let hit = false;
        for (let have of ScimFilter.values(path, resource)) {
            if (isArray(have)) have = ScimFilter.get(have, 'value');
            if (have === null || have === undefined || isArray(have)) continue;
            if (ScimFilter.compareOne(have, op === 'ne' ? 'eq' : op, want, exact)) {
                hit = true;
                break;
            }
        }

        return op === 'ne' ? !hit : hit;
    }

    private static compareOne(have: unknown, op: string, want: ScimFilterValue, exact: boolean): boolean {
        if (typeof want === 'boolean' || want === null) {
            return op === 'eq' && (want === null ? have === null : Scim.bool(have, !want) === want);
        }
        if (typeof have === 'boolean') have = have ? 'true' : 'false';
        let diff: number;
        let haveText: string;
        let wantText: string;
        if (typeof want === 'number' && isNumeric(have)) {
            const a = Number(have);
            diff = a < want ? -1 : a > want ? 1 : 0;
            haveText = phpString(have);
            wantText = phpString(want);
        } else {
            haveText = phpString(have);
            wantText = phpString(want);
            if (!exact) {
                haveText = haveText.toLowerCase();
                wantText = wantText.toLowerCase();
            }
            diff = strcmp(haveText, wantText);
        }

        switch (op) {
            case 'eq':
                return diff === 0;
            case 'co':
                return haveText.includes(wantText);
            case 'sw':
                return haveText.startsWith(wantText);
            case 'ew':
                return haveText.endsWith(wantText);
            case 'gt':
                return diff > 0;
            case 'ge':
                return diff >= 0;
            case 'lt':
                return diff < 0;
            case 'le':
                return diff <= 0;
            default:
                return false;
        }
    }

    private static tokenize(filter: string): Token[] {
        const tokens: Token[] = [];
        const length = filter.length;
        let i = 0;
        while (i < length) {
            const c = filter[i];
            if (SPACE.test(c)) {
                i++;
                continue;
            }
            if (BRACKETS.includes(c)) {
                tokens.push([c, c]);
                i++;
                continue;
            }
            if (c === '"') {
                let j = i + 1;
                while (j < length && filter[j] !== '"') j += filter[j] === '\\' ? 2 : 1;
                if (j >= length) throw ScimException.invalidFilter('A quoted value in the filter is never closed.');
                let value: unknown;
                try {
                    value = JSON.parse(filter.slice(i, j + 1));
                } catch {
                    value = null;
                }
                if (typeof value !== 'string') throw ScimException.invalidFilter("A quoted value in the filter isn't valid.");
                tokens.push(['string', value]);
                i = j + 1;
                continue;
            }
            let j = i;
            while (j < length && !SPACE.test(filter[j]) && !BRACKETS.includes(filter[j]) && filter[j] !== '"') j++;
            tokens.push(['word', filter.slice(i, j)]);
            i = j;
        }

        return tokens;
    }

    private peek(): Token | null {
        return this.tokens[this.at] ?? null;
    }

    private peekWord(word: string): boolean {
        const token = this.peek();
        return token !== null && token[0] === 'word' && token[1].toLowerCase() === word.toLowerCase();
    }

    private next(what: string): Token {
        const token = this.peek();
        if (token === null) throw ScimException.invalidFilter(`The filter ends where ${what} should be.`);
        this.at++;

        return token;
    }

    private expect(kind: string): void {
        const token = this.next(`a ${kind}`);
        if (token[0] !== kind) throw ScimException.invalidFilter(`Expected ${kind} in the filter, not ${JSON.stringify(token[1])}.`);
    }

    private orExpression(): ScimFilterNode {
        let node = this.andExpression();
        while (this.peekWord('or')) {
            this.at++;
            node = { type: 'or', left: node, right: this.andExpression() };
        }

        return node;
    }

    private andExpression(): ScimFilterNode {
        let node = this.unary();
        while (this.peekWord('and')) {
            this.at++;
            node = { type: 'and', left: node, right: this.unary() };
        }

        return node;
    }

    private unary(): ScimFilterNode {
        if (this.peekWord('not')) {
            this.at++;
            this.expect('(');
            const node = this.orExpression();
            this.expect(')');

            return { type: 'not', expr: node };
        }
        if (this.peek()?.[0] === '(') {
            this.at++;
            const node = this.orExpression();
            this.expect(')');

            return node;
        }

        return this.comparison();
    }

    private comparison(): ScimFilterNode {
        const token = this.next('an attribute');
        if (token[0] !== 'word') throw ScimException.invalidFilter(`Expected an attribute in the filter, not ${JSON.stringify(token[1])}.`);
        const head = token[1];
        let filter: ScimFilterNode | null = null;
        let filterSub: string | null = null;
        if (this.peek()?.[0] === '[') {
            this.at++;
            filter = this.orExpression();
            this.expect(']');
            const after = this.peek();
            if (after !== null && after[0] === 'word' && after[1].startsWith('.')) {
                this.at++;
                filterSub = after[1].slice(1);
            }
        }

        let path: ScimPath;
        try {
            path = ScimPath.fromParts(head, filter, filterSub);
        } catch (e) {
            if (e instanceof ScimException) throw ScimException.invalidFilter(e.detail);
            throw e;
        }

        const operator = this.peek();
        const op = operator !== null && operator[0] === 'word' ? operator[1].toLowerCase() : null;

        if (filter !== null && filterSub === null && (op === null || op === 'and' || op === 'or')) return { type: 'has', path };
        if (op === 'pr') {
            this.at++;

            return { type: 'pr', path };
        }
        if (op === null || !OPERATORS.includes(op)) {
            throw ScimException.invalidFilter(op === null ? `Expected an operator after ${head}.` : `${op} isn't a filter operator. Use eq, ne, co, sw, ew, gt, ge, lt, le or pr.`);
        }
        this.at++;

        const value = this.next('a value');

        return { type: 'cmp', path, op, value: ScimFilter.literal(value) };
    }

    private static literal([kind, value]: Token): ScimFilterValue {
        if (kind === 'string') return value;
        if (kind === 'word' && value.toLowerCase() === 'true') return true;
        if (kind === 'word' && value.toLowerCase() === 'false') return false;
        if (kind === 'word' && value.toLowerCase() === 'null') return null;
        if (kind === 'word' && isNumeric(value)) return value.includes('.') ? parseFloat(value) : Math.trunc(Number(value));
        throw ScimException.invalidFilter(`Values in filters are quoted strings, numbers, true, false or null; not ${JSON.stringify(value)}.`);
    }
}

