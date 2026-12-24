import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { siAdminer, siAdonisjs } from 'simple-icons';
import TemplateIcon from '@/ui/components/workspace/TemplateIcon';
import { siChainos } from '@/ui/lib/customBrandIcons';
import { serviceBrand } from '@/ui/lib/serviceBrand';

test('deployment icons keep both shared and template-only marks and the fallback', () => {
    const render = (icon: string) => renderToStaticMarkup(createElement(TemplateIcon, { icon, colored: true }));
    expect(render('adminer')).toContain(siAdminer.path);
    expect(render('adonisjs')).toContain(siAdonisjs.path);
    expect(render('missing')).toContain('aria-hidden="true"');
});

test('ChainOS shows its own logo in the catalog and on a machine that runs it', () => {
    const catalogue = renderToStaticMarkup(createElement(TemplateIcon, { icon: 'chainos', colored: true }));
    expect(catalogue).toContain(siChainos.path);
    expect(serviceBrand('ghcr.io/ahm0xc/chainos')).toBe(siChainos);
});
