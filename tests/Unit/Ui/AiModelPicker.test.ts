import { afterEach, expect, test, vi } from 'vitest';
import type { ModelChoice } from '@/ui/components/integrations/AiModelPicker';
import type { ModelGroup } from '@/ui/lib/modelSearch';
import { installDom } from '../../js/dom';

const window = installDom();
// What the popup asks of a browser that jsdom doesn't have, or that Node doesn't put on its globals.
class Observer {
    observe() {}
    unobserve() {}
    disconnect() {}
}
for (const name of ['HTMLElement', 'Element', 'Node', 'NodeFilter', 'CustomEvent', 'MutationObserver', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame'] as const)
    Object.assign(globalThis, { [name]: window[name] });
Object.assign(globalThis, { ResizeObserver: Observer, IS_REACT_ACT_ENVIRONMENT: true });

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { default: AiModelPicker } = await import('@/ui/components/integrations/AiModelPicker');

const model = (i: number): ModelChoice => ({ value: `openrouter:vendor/model-${i}`, label: `Vendor: Model ${i}`, id: `vendor/model-${i}` });
const automatic: ModelGroup<ModelChoice> = { label: null, options: [{ value: '', label: 'Automatic' }] };
const many: ModelGroup<ModelChoice>[] = [automatic, { label: 'OpenRouter', options: Array.from({ length: 500 }, (_, i) => model(i)) }];
const few: ModelGroup<ModelChoice>[] = [
    {
        label: null,
        name: 'Anthropic',
        options: ['Claude Opus', 'Claude Haiku', 'Fable'].map((label) => ({ value: label, label })),
    },
];

const box = document.body.appendChild(document.createElement('div'));
let root = createRoot(box);

afterEach(async () => {
    await act(async () => root.unmount());
    root = createRoot(box);
});

async function open(value: string, groups: ModelGroup<ModelChoice>[], onOuterKey = () => {}) {
    const onValueChange = vi.fn();
    await act(async () => root.render(createElement('div', { onKeyDown: onOuterKey }, createElement(AiModelPicker, { value, groups, label: 'Model', onValueChange }))));
    await act(async () => box.querySelector('button')!.click());

    return onValueChange;
}

const options = () => [...document.querySelectorAll('[role="option"]')];
const highlighted = () => document.querySelector('[role="option"][data-highlighted]')?.textContent;

async function press(key: string) {
    await act(async () => document.activeElement!.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
}

async function type(text: string) {
    const input = document.activeElement as HTMLInputElement;
    await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(input, text);
        input.dispatchEvent(new window.Event('input', { bubbles: true }));
    });
}

test('the arrows open it from the closed button', async () => {
    for (const key of ['ArrowDown', 'ArrowUp']) {
        await act(async () => root.render(createElement(AiModelPicker, { value: 'Fable', groups: few, label: 'Model', onValueChange: () => {} })));
        await act(async () => box.querySelector('button')!.focus());
        expect(options()).toHaveLength(0);
        await press(key);
        expect(options()).toHaveLength(3);
        await act(async () => root.unmount());
        root = createRoot(box);
    }
});

test('a long list draws only the rows in view, and the search finds the rest', async () => {
    const picked = await open('openrouter:vendor/model-400', many);

    expect(document.activeElement?.getAttribute('aria-label')).toBe('Search models');
    expect(options().length).toBeLessThan(40);
    // The chosen model is marked and highlighted, even while its row is out of view.
    expect(highlighted()).toBe('Vendor: Model 400');
    expect(document.querySelector('[aria-selected="true"]')?.textContent).toBe('Vendor: Model 400');
    expect(document.getElementById(document.activeElement!.getAttribute('aria-activedescendant')!)?.textContent).toBe('Vendor: Model 400');

    await type('openrouter model480');
    expect(options().map((el) => el.textContent)).toEqual(['Vendor: Model 480']);
    await press('Enter');
    expect(picked.mock.calls).toEqual([['openrouter:vendor/model-480']]);
    expect(options()).toHaveLength(0);
});

test('a search nothing matches says so, picks nothing, and highlights the first match once corrected', async () => {
    const picked = await open('', many);

    await type(' zzz ');
    expect(document.querySelector('[role="status"]')?.textContent).toBe('No models match “zzz”.');
    await press('Enter');
    expect(picked).not.toHaveBeenCalled();

    await type('model-49');
    expect(highlighted()).toBe('Vendor: Model 49');
});

test('arrows, Home and End move the highlight and stop at the ends, and Escape stays in the popup', async () => {
    const outer = vi.fn();
    const picked = await open('', many, outer);

    expect(highlighted()).toBe('Automatic');
    await press('ArrowUp');
    expect(highlighted()).toBe('Automatic');
    await press('ArrowDown');
    expect(highlighted()).toBe('Vendor: Model 0');
    await press('End');
    await press('ArrowDown');
    expect(highlighted()).toBe('Vendor: Model 499');
    await press('Home');
    await press('Enter');
    // The model already chosen is not saved again.
    expect(picked).not.toHaveBeenCalled();

    await open('', many, outer);
    await press('Escape');
    expect(options()).toHaveLength(0);
    expect(outer).not.toHaveBeenCalled();
});

test('a short list has no search field, and typing a name with a space moves the highlight', async () => {
    const picked = await open('Fable', few);

    expect(document.querySelector('input')).toBeNull();
    expect(document.activeElement?.getAttribute('role')).toBe('listbox');
    expect(highlighted()).toBe('Fable');
    for (const key of 'claude h') await press(key);
    expect(highlighted()).toBe('Claude Haiku');
    expect(picked).not.toHaveBeenCalled();
    await press('Enter');
    expect(picked.mock.calls).toEqual([['Claude Haiku']]);
});
