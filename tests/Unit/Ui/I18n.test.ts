import { describe, expect, it } from 'vitest';
import { choose, makeReplacements, setActiveLanguage, trans, transChoice } from '@/ui/lib/i18n';

describe('client translations (laravel-vue-i18n semantics)', () => {
    it('replaces :placeholders in all three cases, longest key first', () => {
        expect(makeReplacements('Hi :name, :NAME, :Name', { name: 'ada' })).toBe('Hi ada, ADA, Ada');
        expect(makeReplacements(':count of :counter', { count: 1, counter: 'x' })).toBe('1 of x');
    });

    it('looks keys up in the active language and falls back to the key', () => {
        setActiveLanguage('de', { 'Sign in': 'Anmelden', 'Hello :name': 'Hallo :name' });
        expect(trans('Sign in')).toBe('Anmelden');
        expect(trans('Hello :name', { name: 'Ada' })).toBe('Hallo Ada');
        expect(trans('Not translated')).toBe('Not translated');
        setActiveLanguage('en', {});
    });

    it('chooses plural forms like Laravel', () => {
        expect(transChoice(':count machine|:count machines', 1)).toBe('1 machine');
        expect(transChoice(':count machine|:count machines', 3)).toBe('3 machines');
        expect(choose('{0} none|[1,1] one|[2,*] many', 0, 'en')).toBe('none');
        expect(choose('{0} none|[1,1] one|[2,*] many', 5, 'en')).toBe('many');
    });
});
