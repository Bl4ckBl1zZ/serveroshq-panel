/**
 * Illuminate\Support\MessageBag: messages keyed by attribute, in insertion order.
 *
 *   errors.has('email'); errors.first('email'); errors.get('items.*'); errors.all()
 *   errors.toJSON()   // { email: ['The email field is required.'] }
 */
import { strIs } from './support';

export class MessageBag {
    private readonly messagesByKey = new Map<string, string[]>();

    constructor(messages: Record<string, string | string[]> = {}) {
        for (const [key, value] of Object.entries(messages)) {
            for (const m of Array.isArray(value) ? value : [value]) this.add(key, m);
        }
    }

    /** Adds a message unless the key already holds the same text. */
    add(key: string, message: string): this {
        const list = this.messagesByKey.get(key);
        if (!list) this.messagesByKey.set(key, [message]);
        else if (!list.includes(message)) list.push(message);
        return this;
    }

    addIf(condition: boolean, key: string, message: string): this {
        return condition ? this.add(key, message) : this;
    }

    merge(messages: MessageBag | Record<string, string[]>): this {
        const source = messages instanceof MessageBag ? messages.toArray() : messages;
        for (const [key, list] of Object.entries(source)) {
            const existing = this.messagesByKey.get(key) ?? [];
            this.messagesByKey.set(key, [...existing, ...list]);
        }
        return this;
    }

    /** True when every key has at least one message. With no key: any message at all. */
    has(key?: string | string[] | null): boolean {
        if (this.isEmpty()) return false;
        if (key === undefined || key === null) return this.any();
        const keys = Array.isArray(key) ? key : [key];
        return keys.every((k) => this.first(k) !== '');
    }

    hasAny(keys: string[]): boolean {
        if (this.isEmpty()) return false;
        return keys.some((k) => this.has(k));
    }

    missing(key: string | string[]): boolean {
        const keys = Array.isArray(key) ? key : [key];
        return !this.hasAny(keys);
    }

    /** The first message for a key (wildcards allowed), or of the whole bag. '' when none. */
    first(key?: string | null): string {
        const list = key === undefined || key === null ? this.all() : this.get(key);
        if (Array.isArray(list)) return list[0] ?? '';
        const firstKey = Object.keys(list)[0];
        return firstKey === undefined ? '' : (list[firstKey][0] ?? '');
    }

    /** Messages for a key; for a wildcard key, a map of matching keys to their messages. */
    get(key: string): string[] | Record<string, string[]>;
    get(key: string): string[] | Record<string, string[]> {
        const direct = this.messagesByKey.get(key);
        if (direct) return [...direct];
        if (key.includes('*')) {
            const out: Record<string, string[]> = {};
            for (const [k, list] of this.messagesByKey) if (strIs(key, k)) out[k] = [...list];
            return out;
        }
        return [];
    }

    /** Every message, flattened in order. */
    all(): string[] {
        return [...this.messagesByKey.values()].flat();
    }

    /** Unique messages, in order. */
    unique(): string[] {
        return [...new Set(this.all())];
    }

    keys(): string[] {
        return [...this.messagesByKey.keys()];
    }

    forget(key: string): this {
        this.messagesByKey.delete(key);
        return this;
    }

    count(): number {
        return this.all().length;
    }

    any(): boolean {
        return this.count() > 0;
    }

    isEmpty(): boolean {
        return !this.any();
    }

    isNotEmpty(): boolean {
        return this.any();
    }

    /** getMessages() / toArray(). */
    messages(): Record<string, string[]> {
        return this.toArray();
    }

    toArray(): Record<string, string[]> {
        const out: Record<string, string[]> = {};
        for (const [k, v] of this.messagesByKey) out[k] = [...v];
        return out;
    }

    toJSON(): Record<string, string[]> {
        return this.toArray();
    }
}
