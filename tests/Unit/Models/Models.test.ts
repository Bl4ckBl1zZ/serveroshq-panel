/**
 * Every model matches port/manifest/models.json: class, table, keys, static config,
 * casts and every relation with its keys. Driven by the manifest, so a model or
 * relation missing in the port fails here.
 */
import { sql } from 'kysely';
import { describe, expect, it } from 'vitest';
import { db } from '@/server/db';
import { allModels, Machine, modelsByPhpClass, Project, User, Workspace } from '@/server/models';
import { WorkflowGraph } from '@/server/casts/WorkflowGraph';
import * as enums from '@/server/enums';
import { Model, resolveMorph, type ModelClass } from '@/server/orm/Model';
import { BelongsTo, BelongsToMany, HasMany, HasOne, MorphMany, MorphTo, MorphToMany } from '@/server/orm/relations';
import { manifestModels, schemaColumns } from './manifest';

const basename = (cls: string) => cls.split('\\').pop()!;
const columns = schemaColumns();
const modelOf = (phpClass: string): ModelClass => {
    const cls = modelsByPhpClass.get(phpClass);
    if (!cls) throw new Error(`No model for ${phpClass}`);
    return cls;
};

/**
 * #[Appends] the manifest dump missed: User's `avatar` is appended in PHP
 * (app/Models/User.php:52; tests/Feature/AvatarTest.php asserts it in toArray()).
 */
const APPENDS_ATTRIBUTE: Record<string, string[]> = { 'App\\Models\\User': ['avatar'] };

/** Instance fields of orm/Model that a column of the same name would never reach. */
const INSTANCE_FIELDS = ['attributes', 'original', 'changes', 'relations', 'exists', 'wasRecentlyCreated', 'instanceHidden', 'instanceVisible', 'instanceAppends', 'decryptCache', 'then'];

describe('models', () => {
    it('registers every App\\Models class plus the vendor models that routes and relations use', () => {
        const expected = [...manifestModels.map((m) => m.class), 'Laravel\\Passkeys\\Passkey', 'Illuminate\\Notifications\\DatabaseNotification'].sort();
        expect([...modelsByPhpClass.keys()].sort()).toEqual(expected);
        expect(allModels).toHaveLength(expected.length);
        for (const cls of allModels) {
            expect(cls.prototype).toBeInstanceOf(Model);
            expect(cls.phpClass).not.toBe('');
            expect(resolveMorph(cls.phpClass)).toBe(cls);
        }
    });

    it('reads casts with the same precedence as the public map and honours overrides', () => {
        class Sample extends Model {
            static override casts = { id: 'string', updated_at: 'int' } as const;
        }
        class Custom extends Sample {
            override getCasts() {
                return { ...super.getCasts(), value: 'bool' as const };
            }
        }
        const attrs = { id: '07', updated_at: '99', value: '0' };
        const sample = new Sample().setRawAttributes(attrs);
        expect(sample.getAttribute('id')).toBe('07');
        expect(sample.getAttribute('updated_at')).toBe(99);
        expect(sample.getAttribute('value')).toBe('0');
        expect(new Custom().setRawAttributes(attrs).getAttribute('value')).toBe(false);
    });

    it('maps the morph aliases like AppServiceProvider', () => {
        expect(resolveMorph('machine')).toBe(Machine);
        expect(resolveMorph('project')).toBe(Project);
        expect(new Machine().getMorphClass()).toBe('machine');
        expect(new Project().getMorphClass()).toBe('project');
        expect(new User().getMorphClass()).toBe('App\\Models\\User');
    });

    it('has a table in the schema and in the migrated database for every model', async () => {
        const rows = await sql<{ name: string }>`select name from sqlite_master where type = 'table'`.execute(db());
        const migrated = new Set(rows.rows.map((r) => r.name));
        for (const cls of allModels) {
            // Laravel's Notifiable relation: the app has no notifications table.
            if (cls.phpClass === 'Illuminate\\Notifications\\DatabaseNotification') continue;
            expect(columns.has(cls.table), `${cls.phpClass}: ${cls.table} in schema.sql`).toBe(true);
            expect(migrated.has(cls.table), `${cls.phpClass}: ${cls.table} migrated`).toBe(true);
        }
    });

    it('only shadows the documented columns with model members', () => {
        const shadowed: Record<string, string[]> = {};
        for (const cls of allModels) {
            const hits = (columns.get(cls.table) ?? []).filter((col) => INSTANCE_FIELDS.includes(col) || col in cls.prototype);
            if (hits.length) shadowed[cls.name] = hits;
        }
        expect(shadowed).toEqual({ DaemonJob: ['then'], ProjectEnvironment: ['refresh'] });
    });

    describe.each(manifestModels.map((m) => [basename(m.class), m] as const))('%s', (_name, m) => {
        const cls = modelOf(m.class);

        it('has the same table, keys and static config', () => {
            expect(cls.name).toBe(basename(m.class));
            expect(cls.table).toBe(m.table);
            expect(cls.primaryKey).toBe(m.primaryKey);
            expect(cls.keyType).toBe(m.keyType === 'string' ? 'string' : 'int');
            expect(cls.incrementing).toBe(m.incrementing);
            expect(cls.timestamps).toBe(m.timestamps);
            expect([...cls.fillable]).toEqual(m.fillable);
            expect([...cls.guarded]).toEqual(m.guarded);
            expect([...cls.hidden]).toEqual(m.hidden);
            expect([...cls.appends]).toEqual([...m.appends, ...(APPENDS_ATTRIBUTE[m.class] ?? [])]);
            expect([...cls.defaultWith]).toEqual(m.with);
        });

        it('has the same casts', () => {
            const casts = new cls().getCasts();
            for (const [column, cast] of Object.entries(m.casts)) {
                const ours = casts[column];
                if (cast.startsWith('App\\Enums\\')) {
                    expect(ours, column).toEqual({ enum: (enums as Record<string, unknown>)[basename(cast)] });
                } else if (cast === 'App\\Casts\\WorkflowGraph') {
                    expect(ours, column).toBe(WorkflowGraph);
                } else {
                    expect(ours, column).toBe(cast);
                }
            }
            const timestamps = [cls.CREATED_AT, cls.UPDATED_AT].filter((c): c is string => cls.timestamps && c !== null);
            const extra = Object.keys(casts).filter((k) => !(k in m.casts) && !timestamps.includes(k));
            expect(extra).toEqual([]);
        });

        it.each(m.relations.map((r) => [r.name, r] as const))('relation %s resolves with the same keys', (_rel, r) => {
            const model = new cls();
            const fn = (model as unknown as Record<string, unknown>)[r.name];
            expect(typeof fn, `${m.class}::${r.name}()`).toBe('function');
            const relation = (fn as () => unknown).call(model) as Record<string, unknown> & { related?: ModelClass };
            const types: Record<string, unknown> = { BelongsTo, HasMany, HasOne, MorphMany, MorphTo, MorphToMany, BelongsToMany };
            expect((relation as object).constructor).toBe(types[r.type]);
            const pivotKey = (q?: string) => q!.split('.').pop();
            switch (r.type) {
                case 'BelongsTo':
                    expect(relation.related!.phpClass).toBe(r.related);
                    expect(relation.foreignKey).toBe(r.foreignKeyName);
                    expect(relation.ownerKey).toBe(r.ownerKeyName);
                    break;
                case 'HasMany':
                case 'HasOne':
                    expect(relation.related!.phpClass).toBe(r.related);
                    expect(relation.foreignKey).toBe(r.foreignKeyName);
                    expect(relation.localKey).toBe(r.localKeyName);
                    break;
                case 'MorphMany':
                    expect(relation.related!.phpClass).toBe(r.related);
                    expect(relation.morphType).toBe(r.morphType);
                    expect(relation.foreignKey).toBe(r.foreignKeyName);
                    expect(relation.localKey).toBe(r.localKeyName);
                    break;
                case 'MorphTo':
                    expect(relation.morphType).toBe(r.morphType);
                    expect(relation.foreignKey).toBe(r.foreignKeyName);
                    expect(relation.ownerKey).toBe(r.ownerKeyName ?? null);
                    break;
                case 'MorphToMany':
                    expect(relation.related!.phpClass).toBe(r.related);
                    expect(relation.pivotTable).toBe(r.table);
                    expect(`${String(relation.morphName)}_type`).toBe(r.morphType);
                    expect(relation.foreignPivotKey).toBe(pivotKey(r.qualifiedForeignPivotKeyName));
                    expect(relation.relatedPivotKey).toBe(pivotKey(r.qualifiedRelatedPivotKeyName));
                    // morphedByMany (Tag::machines) keeps the related model's type in the pivot.
                    expect(relation.inverse).toBe(pivotKey(r.qualifiedForeignPivotKeyName) !== `${String(relation.morphName)}_id`);
                    break;
                case 'BelongsToMany':
                    expect(relation.related!.phpClass).toBe(r.related);
                    expect(relation.pivotTable).toBe(r.table);
                    expect(relation.foreignPivotKey).toBe(pivotKey(r.qualifiedForeignPivotKeyName));
                    expect(relation.relatedPivotKey).toBe(pivotKey(r.qualifiedRelatedPivotKeyName));
                    break;
                default:
                    throw new Error(`Unexpected relation type ${r.type}`);
            }
        });
    });

    it('binds Project by uid and the rest by id', () => {
        expect(new Project().getRouteKeyName()).toBe('uid');
        expect(new Workspace().getRouteKeyName()).toBe('id');
    });
});
