import Database from 'better-sqlite3';
import { beforeEach, describe, expect, it } from 'vitest';
import { createSqliteDbFromHandle, setDb } from '@/server/db';
import { Model } from '@/server/orm/Model';
import { travelTo, travelBack } from '@/server/laravel/clock';

interface PostAttrs {
    id: number;
    title: string;
    meta: Record<string, unknown> | null;
    published: boolean;
    author_id: number | null;
    created_at: Date | null;
}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging, @typescript-eslint/no-empty-object-type
interface Post extends PostAttrs {}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
class Post extends Model {
    static override table = 'posts';
    static override guarded = ['id'];
    static override casts = { meta: 'array', published: 'boolean' } as const;
    static override hidden = ['author_id'];
    static override scopes = { published: (q: ReturnType<typeof Post.query>) => q.where('published', true) };
    author() {
        return this.belongsTo(Author, 'author_id');
    }
    tags() {
        return this.belongsToMany(Tag, 'post_tag', 'post_id', 'tag_id').withPivot('weight');
    }
}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
interface Author {
    id: number;
    name: string;
}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
class Author extends Model {
    static override table = 'authors';
    static override guarded = [];
    static override timestamps = false;
    posts() {
        return this.hasMany(Post, 'author_id');
    }
}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
interface Tag {
    id: number;
    name: string;
}
// eslint-disable-next-line @typescript-eslint/no-unsafe-declaration-merging
class Tag extends Model {
    static override table = 'tags';
    static override guarded = [];
    static override timestamps = false;
}

beforeEach(() => {
    const sqlite = new Database(':memory:');
    sqlite.exec(`
        create table authors (id integer primary key autoincrement, name varchar not null);
        create table posts (id integer primary key autoincrement, title varchar not null, meta text, published tinyint(1) not null default '0', author_id integer, created_at datetime, updated_at datetime);
        create table tags (id integer primary key autoincrement, name varchar not null);
        create table post_tag (post_id integer not null, tag_id integer not null, weight integer);
    `);
    setDb(createSqliteDbFromHandle(sqlite));
    travelBack();
});

describe('orm', () => {
    it('creates, casts, updates and serialises', async () => {
        travelTo('2026-12-03 10:00:00');
        const author = await Author.create({ name: 'Ada' });
        const post = await Post.create({ title: 'Hi', meta: { a: 1 }, published: true, author_id: author.id });
        expect(post.id).toBe(1);
        expect(post.meta).toEqual({ a: 1 });
        expect(post.published).toBe(true);
        expect(post.toJSON()).toEqual({ id: 1, title: 'Hi', meta: { a: 1 }, published: true, created_at: '2026-12-03T10:00:00.000000Z', updated_at: '2026-12-03T10:00:00.000000Z' });
        const fresh = (await Post.find(1))!;
        expect(fresh.published).toBe(true);
        expect(fresh.isDirty()).toBe(false);
        fresh.title = 'Bye';
        expect(fresh.isDirty('title')).toBe(true);
        await fresh.save();
        expect(fresh.wasChanged('title')).toBe(true);
        expect((await Post.query().scope('published').pluck('title'))).toEqual(['Bye']);
        expect(await Post.where('published', false).count()).toBe(0);
    });

    it('loads relations, eager and lazy, and pivots', async () => {
        const ada = await Author.create({ name: 'Ada' });
        await ada.posts().create({ title: 'One' });
        await ada.posts().create({ title: 'Two' });
        const posts = await Post.with('author').orderBy('id').get();
        expect(posts.map((p) => p.getRelation<Author>('author').name)).toEqual(['Ada', 'Ada']);
        expect((await ada.posts()).length).toBe(2);
        const tag = await Tag.create({ name: 'x' });
        await posts[0].tags().attach(tag.id, { weight: 5 });
        const tags = await posts[0].tags();
        expect(tags[0].getRelation<Record<string, unknown>>('pivot').weight).toBe(5);
        expect(await Author.query().whereHas('posts', (q) => q.where('title', 'Two')).count()).toBe(1);
        const withCount = await Author.query().withCount('posts').first();
        expect(withCount!.getAttribute('posts_count')).toBe(2);
        expect(JSON.parse(JSON.stringify(await Author.with('posts').first()))).toMatchObject({ name: 'Ada', posts: [{ title: 'One' }, { title: 'Two' }] });
        await posts[0].tags().sync([]);
        expect(await posts[0].tags().count()).toBe(0);
    });

    it('fires model events and lets creating cancel', async () => {
        const seen: string[] = [];
        class Noted extends Author {
            static override booted() {
                this.creating((m: Noted) => {
                    seen.push('creating');
                    if (m.name === 'stop') return false;
                });
                this.created(() => void seen.push('created'));
            }
        }
        await Noted.create({ name: 'go' });
        const stopped = new Noted({ name: 'stop' });
        expect(await stopped.save()).toBe(false);
        expect(seen).toEqual(['creating', 'created', 'creating']);
        expect(await Author.count()).toBe(1);
    });

    it('fires retrieved for each model a query loads, waiting for each listener', async () => {
        class Loaded extends Author {}
        await Loaded.create({ name: 'first' });
        await Loaded.create({ name: 'second' });
        const seen: string[] = [];
        Loaded.retrieved(async (m: Loaded) => {
            await Promise.resolve();
            seen.push(m.name);
        });
        try {
            expect((await Loaded.query().orderBy('id').get()).map((m) => m.name)).toEqual(['first', 'second']);
            expect(seen).toEqual(['first', 'second']);
            await Loaded.query().where('name', 'second').first();
            expect(seen).toEqual(['first', 'second', 'second']);
            // Another class loading the same rows has no listener, so nothing fires.
            await Author.query().get();
            expect(seen).toHaveLength(3);
        } finally {
            Loaded.flushEventListeners();
        }
    });
});
