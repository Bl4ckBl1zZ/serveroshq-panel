import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { siAdminer, siAdonisjs } from 'simple-icons';
import TemplateIcon from '@/ui/components/workspace/TemplateIcon';

test('deployment icons keep both shared and template-only marks and the fallback', () => {
    const render = (icon: string) => renderToStaticMarkup(createElement(TemplateIcon, { icon, colored: true }));
    expect(render('adminer')).toContain(siAdminer.path);
    expect(render('adonisjs')).toContain(siAdonisjs.path);
    expect(render('missing')).toContain('aria-hidden="true"');
});
