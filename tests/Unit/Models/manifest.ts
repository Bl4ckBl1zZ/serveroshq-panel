/** The parity manifest the model tests are driven by (port/manifest/models.json, schema.sql). */
import fs from 'node:fs';
import path from 'node:path';

export interface ManifestRelation {
    name: string;
    type: string;
    declared_in: string;
    related: string;
    foreignKeyName?: string;
    ownerKeyName?: string | null;
    localKeyName?: string;
    morphType?: string;
    table?: string;
    qualifiedForeignPivotKeyName?: string;
    qualifiedRelatedPivotKeyName?: string;
}

export interface ManifestModel {
    class: string;
    table: string;
    primaryKey: string;
    keyType: string;
    incrementing: boolean;
    timestamps: boolean;
    fillable: string[];
    guarded: string[];
    hidden: string[];
    appends: string[];
    with: string[];
    casts: Record<string, string>;
    lifecycle_hooks: string[];
    relations: ManifestRelation[];
}

const root = path.resolve(import.meta.dirname, '../../..');

export const manifestModels = JSON.parse(fs.readFileSync(path.join(root, 'port/manifest/models.json'), 'utf8')) as ManifestModel[];

/** Table -> column names, from the SQLite schema dump. */
export function schemaColumns(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const line of fs.readFileSync(path.join(root, 'port/manifest/schema.sql'), 'utf8').split('\n')) {
        const m = /^CREATE TABLE IF NOT EXISTS "(\w+)" \((.*)\);$/.exec(line);
        if (!m) continue;
        out.set(
            m[1],
            [...m[2].matchAll(/(?:^|, )"(\w+)" \w+/g)].map((c) => c[1]),
        );
    }
    return out;
}
