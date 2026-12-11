/** Small PHP-array helpers the load balancing drivers share (not a PHP class). */
import { __, type Replace } from '@/server/laravel/translator';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import type { Workspace } from '@/server/models/Workspace';

export type Bag = Record<string, unknown>;

export function isRecord(value: unknown): value is Bag {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** A PHP array's values, list or map. */
export function valuesOf(value: unknown): unknown[] {
    return Array.isArray(value) ? value : isRecord(value) ? Object.values(value) : [];
}

/** array_values(array_unique(array_filter($value, 'is_int'))). */
export function intList(value: unknown): number[] {
    return [...new Set(valuesOf(value).filter((v): v is number => typeof v === 'number' && Number.isInteger(v)))];
}

/** $machine->workspace?->owner */
export async function ownerOf(machine: Machine): Promise<User | null> {
    const workspace = await machine.related<Workspace | null>('workspace');
    return workspace === null ? null : await workspace.related<User | null>('owner');
}

/** mb_substr($s, 0, $length). */
export function mbCut(s: string, length: number): string {
    return Array.from(s).slice(0, length).join('');
}

/** LoadBalancerDriver::t(): the line in the app's language. */
export function t(text: string, replace: Replace = {}): string {
    return __(text, replace);
}
