/**
 * ServiceTemplateCatalog / ServiceTemplate against PHP (fixture from
 * port/oracle/probes/MachineShowTemplatesSshProbeTest.php, compacted into
 * tests/fixtures/machines/service_templates.json), and templates.json kept current.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { MachineFactory } from '@tests/factories';
import { config } from '@tests/harness';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';

interface Fixture {
    count: number;
    sha256: string;
    first: Record<string, unknown>[];
    slugs: string[];
    oldDaemon: [string, boolean, string | null][];
    newDaemon: [string, boolean, string | null][];
    search: Record<string, unknown[]>;
    controlsHost: Record<string, [boolean, number | null, boolean]>;
}

const fixture = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../fixtures/machines/service_templates.json'), 'utf8')) as Fixture;
/** resources/service-templates/*.php of the Laravel app, frozen by port/scripts/freeze-laravel-fixtures.mjs. */
const phpTemplates = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../fixtures/laravel-source/service_template_files.json'), 'utf8')) as { templates: string[] };
/** templates.json is where templates are added now, so the catalog can have more than PHP did. */
const phpSlugs = new Set(fixture.slugs);

/** Without the Cloudflare fields, which came after the fixture. */
function withoutCloudflare<T extends object>(row: T): Record<string, unknown> {
    const { cloudflareUrl: _url, cloudflareNotes: _notes, setupWarnings: _warnings, ...rest } = row as Record<string, unknown>;
    return rest;
}

test('templates.json has every template file', () => {
    const files = phpTemplates.templates;
    const data = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../../../src/server/support/ServiceTemplates/templates.json'), 'utf8')) as Record<string, unknown>;
    expect(Object.keys(data)).toEqual(expect.arrayContaining(files));
});

test('the catalog lists the templates in PHP’s order with PHP’s page props', () => {
    const catalog = new ServiceTemplateCatalog();
    const props = catalog.toPageProps().filter((t) => phpSlugs.has(String(t.slug))).map(withoutCloudflare);
    expect(props).toHaveLength(fixture.count);
    expect(props.map((t) => t.slug)).toStrictEqual(fixture.slugs);
    expect(props.slice(0, 3)).toStrictEqual(fixture.first);
    expect(crypto.createHash('sha256').update(JSON.stringify(props)).digest('hex')).toBe(fixture.sha256);
});

test('a machine’s daemon and bridge change needsUpdate and the notes like PHP', async () => {
    config({ 'daemon.deploy_build_since': '0.30.0' });
    const old = await MachineFactory.new().create({ daemon_version: 'v0.10.0' });
    await old
        .forceFill({ facts: { interfaces: [{ name: 'eth0', addresses: ['10.0.0.2/24'] }, { name: 'docker0', addresses: ['fe80::1/64', '172.18.0.1/16'] }] } })
        .save();
    const current = await MachineFactory.new().create({ daemon_version: '0.31.2' });
    const pick = (props: Record<string, unknown>[]) => props.filter((t) => phpSlugs.has(String(t.slug)) && (t.needsUpdate || t.notes)).map((t) => [t.slug, t.needsUpdate, t.notes]);
    const catalog = new ServiceTemplateCatalog();

    expect(pick(catalog.toPageProps(old))).toStrictEqual(fixture.oldDaemon);
    expect(pick(catalog.toPageProps(current))).toStrictEqual(fixture.newDaemon);
});

test('search, controlsHost and the other fields match PHP', () => {
    const catalog = new ServiceTemplateCatalog();
    // Templates added since the port (Beszel matches "monitoring") rank among PHP's; PHP's own still come back in its order.
    for (const [query, expected] of Object.entries(fixture.search)) {
        expect(catalog.search(query, Number.MAX_SAFE_INTEGER).filter((t) => phpSlugs.has(t.slug)).slice(0, 7).map(withoutCloudflare), query).toStrictEqual(expected);
    }
    const hosts = Object.fromEntries([...catalog.all()].filter(([slug]) => phpSlugs.has(slug)).map(([slug, t]) => [slug, [t.controlsHost(), t.healthRetries, t.dockerfile !== null]]));
    expect(hosts).toStrictEqual(fixture.controlsHost);
    expect(catalog.find('postgres')?.name).toBe('PostgreSQL');
    expect(catalog.find('nope')).toBeNull();
});

test('OrangePost keeps its Cloudflare option on its catalogue entry', () => {
    const cloudflare = new ServiceTemplateCatalog().forMarketing().filter((app) => app.cloudflareUrl !== null);
    expect(cloudflare.map((app) => app.slug)).toEqual(['orangepost']);
    expect(cloudflare[0].cloudflareUrl!.endsWith('/tree/60ce0d9d5a2f8b56d92c9594efed2cffd8364480')).toBe(true);
});
