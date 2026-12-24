/** tests/js/workspace-theme.test.mjs */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';

import {
    BRIDGE_ID,
    STYLE_ID,
    THEME_BRIDGE,
    applyThemeStyles,
    themeBridgeCss,
} from '@/ui/lib/themeBridge';

class StyleElement {
    id = '';
    textContent = '';
    parent: Head | null = null;

    get nextElementSibling(): StyleElement | null {
        if (!this.parent) return null;
        const siblings = this.parent.children;
        return siblings[siblings.indexOf(this) + 1] ?? null;
    }

    remove() {
        if (!this.parent) return;
        this.parent.children.splice(this.parent.children.indexOf(this), 1);
        this.parent = null;
    }
}

class Head {
    children: StyleElement[] = [];

    get lastElementChild() {
        return this.children.at(-1) ?? null;
    }

    append(element: StyleElement) {
        element.remove();
        this.children.push(element);
        element.parent = this;
    }

    insertBefore(element: StyleElement, reference: StyleElement) {
        element.remove();
        const at = this.children.indexOf(reference);
        this.children.splice(at === -1 ? this.children.length : at, 0, element);
        element.parent = this;
    }
}

function makeDocument() {
    const head = new Head();
    const document = {
        head,
        createElement: () => new StyleElement(),
        getElementById: (id: string) => head.children.find((el) => el.id === id) ?? null,
    } as unknown as Document;

    return { head, document };
}

test('the bridge maps the theme colours into the dashboard tokens', () => {
    const css = [
        'html:root { --ds-text: #2e3440; --ds-sidebar: #d8dee9; --ds-frame: #e5e9f0; --ds-border: #d8dee9; --ds-card: #eceff4; }',
        'html.dark { --ds-text: #eceff4; --ds-sidebar: #242933; --ds-frame: #2e3440; --ds-border: #4c566a; --ds-card: #3b4252; }',
    ].join('\n');
    const bridge = themeBridgeCss(css);

    assert.match(bridge, /^:root \{/);
    assert.doesNotMatch(bridge, /html:root/);
    assert.ok(bridge.includes('--dash-fg-primary: var(--ds-text);'));
    assert.ok(bridge.includes('--dash-bg-sidebar: var(--ds-sidebar);'));
    assert.ok(bridge.includes('--dash-bg-main: var(--ds-frame);'));
    assert.ok(bridge.includes('--dash-edge-card: var(--ds-border);'));
});

test('a partial theme only overrides the tokens it actually sets', () => {
    const bridge = themeBridgeCss('html:root { --ds-accent: #00cc88; }');

    assert.equal(bridge, ':root {\n    --dash-blue: var(--ds-accent);\n}');
    assert.ok(!bridge.includes('--dash-bg-main'));
    assert.ok(!bridge.includes('--dash-edge-card'));
});

test('secondary buttons follow the card colour when the theme sets no button colour', () => {
    const bridge = themeBridgeCss('html:root { --ds-card: #111111; }');

    assert.ok(
        bridge.includes(
            '--dash-button-from: var(--ds-button-bg, var(--ds-card));',
        ),
    );
    assert.ok(
        bridge.includes(
            '--dash-bg-control: var(--ds-button-bg, var(--ds-card));',
        ),
    );
});

test('primary button gradients and text follow the theme primary colours', () => {
    const css =
        'html:root { --ds-primary-bg: #8839ef; --ds-primary-bg-hover: #7730d5; --ds-primary-text: #eff1f5; }';
    const bridge = themeBridgeCss(css);

    assert.ok(bridge.includes('--dash-blue-text: var(--ds-primary-text);'));
    assert.ok(bridge.includes('--dash-blue-from: var(--ds-primary-bg);'));
    assert.ok(bridge.includes('--dash-blue-to: var(--ds-primary-bg);'));
    assert.ok(
        bridge.includes('--dash-blue-hover-from: var(--ds-primary-bg-hover);'),
    );
    assert.ok(
        bridge.includes('--dash-blue-hover-to: var(--ds-primary-bg-hover);'),
    );
});

test('secondary button text follows the theme button text', () => {
    const bridge = themeBridgeCss('html:root { --ds-button-bg: #151515; --ds-button-text: #ffffff; }');

    assert.ok(
        bridge.includes(
            '--dash-button-text: var(--ds-button-text, var(--ds-text));',
        ),
    );
});

test('the bridge is a separate style before the theme, so @import fonts still load', () => {
    const { head, document } = makeDocument();
    const css =
        "@import url('https://fonts.googleapis.com/css2?family=Space+Grotesk&display=swap');\nhtml:root { --ds-frame: #2e3440; }";

    applyThemeStyles(document, css);

    const [bridge, theme] = head.children;
    assert.equal(bridge.id, BRIDGE_ID);
    assert.equal(theme.id, STYLE_ID);
    assert.equal(bridge.nextElementSibling, theme);
    assert.equal(theme.textContent, css);
    assert.ok(theme.textContent.startsWith('@import'));
    assert.doesNotMatch(bridge.textContent, /@import/);
});

test('a direct --dash-* override in the theme wins at the same weight', () => {
    const { head, document } = makeDocument();
    const css = ':root { --ds-frame: #333; --dash-bg-main: #222; }';

    applyThemeStyles(document, css);

    const [bridge, theme] = head.children;
    assert.equal(bridge.nextElementSibling, theme);
    assert.match(bridge.textContent, /^:root \{/);
    assert.match(
        theme.textContent,
        /^:root \{ --ds-frame: #333; --dash-bg-main: #222; \}/,
    );
});

test('a theme with no mapped colours gets no empty bridge style', () => {
    const { head, document } = makeDocument();
    applyThemeStyles(document, 'html:root { --ds-font-ui: serif; }');

    assert.equal(head.children.length, 1);
    assert.equal(head.children[0].id, STYLE_ID);
});

test('turning the theme off removes both styles', () => {
    const { head, document } = makeDocument();
    const css = 'html:root { --ds-accent: #ff0066; }';
    applyThemeStyles(document, css);
    assert.equal(head.children.length, 2);

    applyThemeStyles(document, null);
    assert.equal(head.children.length, 0);
});

test('typing in a theme updates the styles in place and drops a bridge it no longer needs', () => {
    const { head, document } = makeDocument();
    applyThemeStyles(document, 'html:root { --ds-accent: #ff0066; }');
    const [bridge, theme] = head.children;

    // A stylesheet added later goes before both again.
    const later = new StyleElement();
    head.append(later);
    applyThemeStyles(document, 'html:root { --ds-text: #111111; }');
    assert.deepEqual(head.children, [later, bridge, theme]);
    assert.equal(bridge.textContent, ':root {\n    --dash-fg-primary: var(--ds-text);\n    --dash-underline: var(--ds-text);\n    --dash-button-text: var(--ds-button-text, var(--ds-text));\n}');

    applyThemeStyles(document, 'html:root { --ds-font-ui: serif; }');
    assert.deepEqual(head.children, [later, theme]);
});

test('every token the bridge sets is one the dashboard has, and no colour token is left out', () => {
    const css = readFileSync('src/ui/styles/app.css', 'utf8');
    const tokens = new Set([...css.matchAll(/^\s+--dash-([a-z-]+):/gm)].map((match) => match[1]));
    const left = [...tokens].filter((token) => !(token in THEME_BRIDGE)).sort();

    assert.deepEqual(Object.keys(THEME_BRIDGE).filter((token) => !tokens.has(token)), []);
    // Shadows, the lines drawn with them and the see-through hover on the ground have no --ds-* variable to follow.
    assert.deepEqual(left, ['button-inset', 'button-shadow', 'ground-hover', 'shadow-badge', 'shadow-card', 'shadow-field', 'shadow-panel', 'shadow-tile', 'tray-panel-lip']);
});
