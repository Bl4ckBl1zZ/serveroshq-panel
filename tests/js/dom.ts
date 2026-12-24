import { createRequire } from 'node:module';

/**
 * A real DOM on the globals, so DOMPurify, React and the HTML parser run as
 * they do in a browser. Call it before the code under test is loaded: import
 * that with `await import(...)`. jsdom ships no types, hence the require.
 */
export function installDom(): Window & typeof globalThis {
    const { JSDOM } = createRequire(import.meta.url)('jsdom');
    const { window } = new JSDOM('<!doctype html><body></body>', { url: 'https://panel.example.test/', pretendToBeVisual: true });
    Object.assign(globalThis, { window, document: window.document });

    return window;
}
