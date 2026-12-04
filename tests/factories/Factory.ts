/**
 * Laravel's Eloquent factories (Illuminate\Database\Eloquent\Factories\Factory).
 *
 *   await UserFactory.new().create();                        // User::factory()->create()
 *   await UserFactory.new().admin().create({ name: 'Ada' }); // named states are methods
 *   await MachineFactory.new().for(workspace).count(3).create();   // -> Machine[]
 *   await WorkspaceFactory.new().has(MachineFactory.new().count(2)).create();
 *   await factory(User).make();                              // by model class
 *
 * Like Laravel's, a factory is immutable: every method returns a new one. The
 * definition, states (in order), `for()` parents and the overrides passed to
 * make/create are merged first; only then are nested factories created and
 * closures called, so `create({ workspace_id: 5 })` never creates a stray workspace.
 * Attributes are filled without mass-assignment guarding (Model::unguarded).
 */
import { Str } from '@/server/laravel/str';
import { Model, type ModelClass } from '@/server/orm/Model';
import { BelongsTo, BelongsToMany, MorphMany, MorphOne, MorphTo } from '@/server/orm/relations';

export type Attributes = Record<string, unknown>;
type StateFn = (attributes: Attributes, parent: Model | null) => Attributes;
export type State = Attributes | StateFn | Sequence;
type Callback<M> = (model: M) => unknown;
/** Any factory (Factory<User> is not a Factory<Model>: callbacks make it invariant). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyFactory = Factory<any>;

/** Illuminate\Database\Eloquent\Factories\Sequence: cycles through states, one per model. */
export class Sequence {
    index = 0;
    readonly sequence: (Attributes | ((sequence: Sequence) => Attributes))[];

    constructor(...sequence: (Attributes | ((sequence: Sequence) => Attributes))[]) {
        this.sequence = sequence;
    }

    get count(): number {
        return this.sequence.length;
    }

    next(): Attributes {
        const item = this.sequence[this.index % this.sequence.length];
        const value = typeof item === 'function' ? item(this) : item;
        this.index++;
        return value;
    }
}

interface ForParent {
    parent: AnyFactory | Model;
    relationship: string;
    /** BelongsToRelationship::$resolved: a factory parent is created once and shared by every model. */
    resolved?: Promise<Model>;
}

interface HasChild {
    factory: AnyFactory;
    relationship: string;
}

interface Attached {
    factory: AnyFactory | Model | Model[];
    pivot: Attributes | ((model: Model) => Attributes);
    relationship: string;
}

interface FactoryState<M extends Model> {
    count: number | null;
    states: State[];
    has: HasChild[];
    for: ForParent[];
    attached: Attached[];
    afterMaking: Callback<M>[];
    afterCreating: Callback<M>[];
}

/** Typing helper: what count(n) adds so create()/make() are typed as lists. */
export interface Many {
    readonly __many: true;
}

export abstract class Factory<M extends Model> {
    /** The model this factory makes (`protected $model`). */
    abstract readonly model: ModelClass<M>;

    /** The model's default state. */
    abstract definition(): Attributes;

    /** Phantom flag for the type of make()/create(); set by count(). */
    declare readonly __many: boolean;

    protected st: FactoryState<M> = { count: null, states: [], has: [], for: [], attached: [], afterMaking: [], afterCreating: [] };

    /** Factory::new(): a factory with configure() applied. */
    static new<F extends AnyFactory>(this: new () => F, attributes: Attributes = {}): F {
        const f = new this().configure() as F;
        return Object.keys(attributes).length ? (f.state(attributes) as F) : f;
    }

    /** Override to add afterMaking/afterCreating callbacks. */
    configure(): this {
        return this;
    }

    protected newInstance(changes: Partial<FactoryState<M>>): this {
        const copy = Object.create(Object.getPrototypeOf(this)) as this;
        Object.assign(copy, this);
        copy.st = { ...this.st, ...changes };
        return copy;
    }

    // ------------------------------------------------------------ building the factory

    count(count: number): this & Many;
    count(count: null): this;
    count(count: number | null): this {
        return this.newInstance({ count });
    }

    state(state: State): this {
        return this.newInstance({ states: [...this.st.states, state] });
    }

    /** Set one attribute (Factory::set). */
    set(key: string, value: unknown): this {
        return this.state({ [key]: value });
    }

    sequence(...sequence: (Attributes | ((sequence: Sequence) => Attributes))[]): this {
        return this.state(new Sequence(...sequence));
    }

    /** count(n) of a sequence: one model per state. */
    forEachSequence(...sequence: Attributes[]): this & Many {
        return this.state(new Sequence(...sequence)).count(sequence.length);
    }

    /** Belong to a parent (a model, or a factory to create it): `->for($workspace)`. */
    for(parent: AnyFactory | Model, relationship?: string): this {
        const cls = parent instanceof Model ? (parent.constructor as ModelClass) : parent.model;
        return this.newInstance({ for: [...this.st.for, { parent, relationship: relationship ?? Str.camel(cls.name) }] });
    }

    /** Create children after the model: `->has(Machine::factory()->count(3))`. */
    has(factory: AnyFactory, relationship?: string): this {
        return this.newInstance({ has: [...this.st.has, { factory, relationship: relationship ?? Str.camel(Str.plural(factory.model.name)) }] });
    }

    /** Attach many-to-many models after creating: `->hasAttached(User::factory(), ['role' => 'admin'], 'members')`. */
    hasAttached(factory: AnyFactory | Model | Model[], pivot: Attributes | ((model: Model) => Attributes) = {}, relationship?: string): this {
        const cls = factory instanceof Factory ? factory.model : ((Array.isArray(factory) ? factory[0] : factory).constructor as ModelClass);
        return this.newInstance({ attached: [...this.st.attached, { factory, pivot, relationship: relationship ?? Str.camel(Str.plural(cls.name)) }] });
    }

    afterMaking(callback: Callback<M>): this {
        return this.newInstance({ afterMaking: [...this.st.afterMaking, callback] });
    }

    afterCreating(callback: Callback<M>): this {
        return this.newInstance({ afterCreating: [...this.st.afterCreating, callback] });
    }

    // ------------------------------------------------------------ attributes

    /** The merged, unexpanded attributes: definition, then `for` parents, then states. */
    protected getRawAttributes(parent: Model | null): Attributes {
        let attributes = this.definition();
        const states: State[] = this.st.for.length ? [() => this.parentResolvers(), ...this.st.states] : this.st.states;
        for (const state of states) {
            const value = state instanceof Sequence ? state.next() : typeof state === 'function' ? state(attributes, parent) : state;
            attributes = { ...attributes, ...value };
        }
        return attributes;
    }

    /** BelongsToRelationship::attributesFor() for every for(): the foreign key, resolved lazily. */
    protected parentResolvers(): Attributes {
        const out: Attributes = {};
        const probe = new this.model();
        for (const entry of this.st.for) {
            const { parent, relationship } = entry;
            const fn = (probe as unknown as Record<string, unknown>)[relationship];
            if (typeof fn !== 'function') throw new Error(`Call to undefined relationship [${relationship}] on model [${this.model.name}].`);
            const relation = (fn as () => unknown).call(probe);
            const resolve = (): Promise<Model> => (entry.resolved ??= parent instanceof Model ? Promise.resolve(parent) : (parent as AnyFactory).count(null).create());
            if (relation instanceof MorphTo) {
                out[relation.morphType] = async () => (await resolve()).getMorphClass();
                out[relation.foreignKey] = async () => (await resolve()).getKey();
            } else if (relation instanceof BelongsTo) {
                out[relation.foreignKey] = async () => (await resolve()).getAttribute(relation.ownerKey);
            } else {
                throw new Error(`for() needs a BelongsTo or MorphTo relationship; [${relationship}] on [${this.model.name}] is not one.`);
            }
        }
        return out;
    }

    /** Create nested factories, take model keys and call closures (Factory::expandAttributes). */
    protected async expandAttributes(definition: Attributes): Promise<Attributes> {
        const evaluate = async (value: unknown): Promise<unknown> => {
            if (value instanceof Factory) return ((await value.create()) as Model).getKey();
            if (value instanceof Model) return value.getKey();
            return value;
        };
        const out: Attributes = { ...definition };
        for (const [key, value] of Object.entries(out)) out[key] = await evaluate(value);
        for (const [key, value] of Object.entries(out)) {
            if (typeof value === 'function') {
                out[key] = await evaluate(await (value as (attrs: Attributes) => unknown)(out));
            }
        }
        return out;
    }

    /** The attributes of one model, with nested factories created (Factory::raw for one). */
    protected async getExpandedAttributes(parent: Model | null): Promise<Attributes> {
        return this.expandAttributes(this.getRawAttributes(parent));
    }

    // ------------------------------------------------------------ results

    /** The attributes, without making a model: `->raw()` (a list when count() is set). */
    raw(this: this & Many, attributes?: Attributes, parent?: Model | null): Promise<Attributes[]>;
    raw(attributes?: Attributes, parent?: Model | null): Promise<Attributes>;
    async raw(attributes: Attributes = {}, parent: Model | null = null): Promise<Attributes | Attributes[]> {
        if (Object.keys(attributes).length) return this.state(attributes).raw({}, parent);
        if (this.st.count === null) return this.getExpandedAttributes(parent);
        const out: Attributes[] = [];
        for (let i = 0; i < this.st.count; i++) out.push(await this.getExpandedAttributes(parent));
        return out;
    }

    /** New, unsaved models (afterMaking callbacks run). Nested factories are still created. */
    make(this: this & Many, attributes?: Attributes, parent?: Model | null): Promise<M[]>;
    make(attributes?: Attributes, parent?: Model | null): Promise<M>;
    async make(attributes: Attributes = {}, parent: Model | null = null): Promise<M | M[]> {
        if (Object.keys(attributes).length) return this.state(attributes).make({}, parent);
        if (this.st.count === null) {
            const model = await this.makeInstance(parent);
            await this.callAfterMaking([model]);
            return model;
        }
        if (this.st.count < 1) return [];
        const models: M[] = [];
        for (let i = 0; i < this.st.count; i++) models.push(await this.makeInstance(parent));
        await this.callAfterMaking(models);
        return models;
    }

    /** Saved models: make, save, create `has()` children and attachments, then afterCreating. */
    create(this: this & Many, attributes?: Attributes, parent?: Model | null): Promise<M[]>;
    create(attributes?: Attributes, parent?: Model | null): Promise<M>;
    async create(attributes: Attributes = {}, parent: Model | null = null): Promise<M | M[]> {
        if (Object.keys(attributes).length) return this.state(attributes).create({}, parent);
        const made = (await this.make({}, parent)) as M | M[];
        const models = Array.isArray(made) ? made : [made];
        for (const model of models) {
            await model.save();
            await this.createChildren(model);
        }
        await this.callAfterCreating(models, parent);
        return made;
    }

    /** create() without model events. */
    createQuietly(this: this & Many, attributes?: Attributes, parent?: Model | null): Promise<M[]>;
    createQuietly(attributes?: Attributes, parent?: Model | null): Promise<M>;
    async createQuietly(attributes: Attributes = {}, parent: Model | null = null): Promise<M | M[]> {
        return Model.withoutEvents(() => (this as Factory<M>).create(attributes, parent));
    }

    /** One model, whatever count() says. */
    async createOne(attributes: Attributes = {}): Promise<M> {
        return this.count(null).create(attributes);
    }

    async makeOne(attributes: Attributes = {}): Promise<M> {
        return this.count(null).make(attributes);
    }

    /** One model per set of attributes (or `n` models). */
    async createMany(records: number | Attributes[] = 1): Promise<M[]> {
        const list = typeof records === 'number' ? Array.from({ length: records }, () => ({})) : records;
        const out: M[] = [];
        for (const attrs of list) out.push(await this.count(null).create(attrs));
        return out;
    }

    protected async makeInstance(parent: Model | null): Promise<M> {
        const model = new this.model();
        model.forceFill(await this.getExpandedAttributes(parent));
        return model;
    }

    protected async createChildren(model: M): Promise<void> {
        for (const { factory, relationship } of this.st.has) {
            const relation = relationOf(model, relationship);
            if (relation instanceof MorphMany || relation instanceof MorphOne) {
                await factory.state({ [relation.morphType]: model.getMorphClass(), [relation.foreignKey]: model.getAttribute(relation.localKey) }).create({}, model);
            } else if (relation instanceof BelongsToMany) {
                const created = await factory.create({}, model);
                await relation.attach(created);
            } else if (relation && typeof relation === 'object' && 'foreignKey' in relation && 'localKey' in relation) {
                const r = relation as { foreignKey: string; localKey: string };
                await factory.state({ [r.foreignKey]: model.getAttribute(r.localKey) }).create({}, model);
            } else {
                throw new Error(`has() needs a HasOne, HasMany, MorphOne, MorphMany or BelongsToMany relationship; [${relationship}] is not one.`);
            }
        }
        for (const { factory, pivot, relationship } of this.st.attached) {
            const relation = relationOf(model, relationship);
            if (!(relation instanceof BelongsToMany)) throw new Error(`hasAttached() needs a BelongsToMany relationship; [${relationship}] is not one.`);
            const attachables = factory instanceof Factory ? await factory.create({}, model) : factory;
            for (const attachable of Array.isArray(attachables) ? attachables : [attachables]) {
                await relationOf(model, relationship).attach(attachable, typeof pivot === 'function' ? pivot(model) : pivot);
            }
        }
    }

    protected async callAfterMaking(models: M[]): Promise<void> {
        for (const model of models) for (const callback of this.st.afterMaking) await callback(model);
    }

    protected async callAfterCreating(models: M[], _parent: Model | null): Promise<void> {
        for (const model of models) for (const callback of this.st.afterCreating) await callback(model);
    }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function relationOf(model: Model, name: string): any {
    const fn = (model as unknown as Record<string, unknown>)[name];
    if (typeof fn !== 'function') throw new Error(`Call to undefined relationship [${name}] on model [${model.constructor.name}].`);
    return (fn as () => unknown).call(model);
}
