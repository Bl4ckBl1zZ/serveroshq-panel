/** tests/Feature/AppSearchTest.php */
import { expect, test } from 'vitest';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';

test('a search ranks names that start with it first, featured apps leading', () => {
    const names = ServiceTemplateCatalog.make()
        .search('post', 3)
        .map((t) => t.name);

    expect(names).toEqual(['PostgreSQL', 'PostGIS', 'PostgREST']);
});

test('an exact name comes before names that only contain it', () => {
    const first = ServiceTemplateCatalog.make().search('redis')[0];

    expect(first.slug).toBe('redis');
});

test('a search falls back to descriptions', () => {
    const slugs = ServiceTemplateCatalog.make()
        .search('embeddings', 10)
        .map((t) => t.slug);

    expect(slugs).toContain('pgvector');
});

test('an empty search finds nothing', () => {
    expect(ServiceTemplateCatalog.make().search('   ')).toEqual([]);
});

test('every featured app is in the catalogue', () => {
    const catalogue = ServiceTemplateCatalog.make().all();

    for (const slug of ServiceTemplateCatalog.FEATURED) {
        expect(catalogue.has(slug), slug).toBe(true);
    }
});
