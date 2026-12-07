/**
 * TemplateGuide (app/Support/ServiceTemplates/TemplateGuide.php) against the PHP oracle:
 * the whole page for a few templates that cover each branch, and a SHA-256 of every
 * template's page. Regenerate the fixture with
 *   port/oracle/run.sh php port/oracle/probes/apps_deploy_template_guide.php > tests/fixtures/apps-deploy/template_guides.json
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { ServiceTemplateCatalog } from '@/server/support/ServiceTemplates/ServiceTemplateCatalog';
import { TemplateGuide } from '@/server/support/ServiceTemplates/TemplateGuide';

const fixture = JSON.parse(readFileSync(path.join(__dirname, '../../fixtures/apps-deploy/template_guides.json'), 'utf8')) as {
    guides: Record<string, unknown>;
    sha256: Record<string, string>;
};

const guideOf = (slug: string) => TemplateGuide.for(ServiceTemplateCatalog.make().find(slug)!);

test('the guide pages match PHP’s for templates of every kind', () => {
    for (const [slug, page] of Object.entries(fixture.guides)) {
        expect(guideOf(slug), slug).toStrictEqual(page);
    }
});

test('every template’s guide page is the one PHP makes', () => {
    // Templates added after the port have no PHP guide to compare with.
    const all = new Map([...ServiceTemplateCatalog.make().all()].filter(([slug]) => fixture.sha256[slug] !== undefined));
    expect([...all.keys()].sort()).toStrictEqual(Object.keys(fixture.sha256).sort());
    const differ = [...all.values()].filter((template) => createHash('sha256').update(JSON.stringify(TemplateGuide.for(template))).digest('hex') !== fixture.sha256[template.slug]).map((t) => t.slug);
    expect(differ).toStrictEqual([]);
});
