/**
 * Two server renders in different languages at once: a page that suspends (a lazy chunk, a
 * `use()`d promise) resumes after the other render set its own language, and must still
 * translate in its own. (The client is one render per document and never raced.)
 */
import { createElement, Suspense, use } from 'react';
import { renderToReadableStream } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import { I18nProvider, LanguageScope, loadLanguage, trans, transChoice } from '@/ui/lib/i18n';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function Late({ until }: { until: Promise<void> }) {
    use(until);
    // A plain trans() call, as pages and helpers make them (not the context-bound useTrans()).
    return createElement('p', null, `${trans('Sign in')} / ${transChoice(':count machine|:count machines', 2)}`);
}

async function render(locale: string, until: Promise<void>): Promise<string> {
    const page = createElement(LanguageScope, null, createElement(Suspense, { fallback: null }, createElement(Late, { until })));
    // I18nProvider types its children as required; createElement passes them as the third argument.
    const tree = createElement(I18nProvider as unknown as React.FC<{ locale: string }>, { locale }, page);
    const stream = await renderToReadableStream(tree);
    await stream.allReady;
    return new Response(stream).text();
}

describe('translations in concurrent server renders', () => {
    // Loaded already, as on a server that has rendered these languages before.
    beforeAll(async () => {
        await Promise.all([loadLanguage('de'), loadLanguage('es')]);
    });

    it('keeps each render in its own language after it resumes', async () => {
        const [de, es] = await Promise.all([render('de', wait(40)), render('es', wait(5))]);

        expect(de).toContain('Anmelden');
        expect(de).not.toContain('Iniciar sesión');
        expect(es).toContain('Iniciar sesión');
        expect(es).not.toContain('Anmelden');
    });

    it('keeps an English render in English while another language renders', async () => {
        const [en, de] = await Promise.all([render('en', wait(40)), render('de', wait(5))]);

        expect(en).toContain('Sign in / 2 machines');
        expect(de).toContain('Anmelden');
    });
});
