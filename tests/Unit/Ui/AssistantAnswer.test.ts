import { afterEach, expect, test, vi } from 'vitest';
import { installDom } from '../../js/dom';

const window = installDom();
// Inertia's client asks for this as it loads; jsdom doesn't have it.
Object.assign(window.performance, { getEntriesByType: () => [] });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { act, createElement, StrictMode } = await import('react');
const { createRoot } = await import('react-dom/client');
const { default: AssistantAnswer, codeLabels } = await import('@/ui/components/workspace/AssistantAnswer');
const { createCodeCopier } = await import('@/ui/lib/codeCopy');

const box = document.body.appendChild(document.createElement('div'));
let root = createRoot(box);

afterEach(() => {
    act(() => root.unmount());
    root = createRoot(box);
});

const show = (text: string, copier: ReturnType<typeof createCodeCopier>) =>
    act(() => root.render(createElement(StrictMode, null, createElement(AssistantAnswer, { text, index: 0, copier }))));

test('an answer renders as sanitised nodes, keeps them across renders and copies its code', async () => {
    const write = vi.fn(async () => {});
    const copier = createCodeCopier({ write, labels: codeLabels });
    const text = 'Run:\n\n```sh\nls — la\n```\n\n<img src=x onerror=alert(1)><div class="fixed">x</div>';

    show(text, copier);
    expect(box.querySelectorAll('img, .fixed')).toHaveLength(0);
    const button = box.querySelector<HTMLButtonElement>('button[data-code-copy]')!;
    const pre = box.querySelector('pre');
    button.focus();

    await act(async () => button.click());
    expect(write.mock.calls).toEqual([['ls — la']]);
    expect(button.getAttribute('aria-label')).toBe('Copied');

    show(text, copier);
    expect(box.querySelector('pre')).toBe(pre);
    expect(window.document.activeElement).toBe(button);

    // The next chunk renders the answer again: the new button still says it was copied.
    show(text + '\n\nmore', copier);
    const fresh = box.querySelector('button[data-code-copy]')!;
    expect(fresh).not.toBe(button);
    expect(fresh.getAttribute('aria-label')).toBe('Copied');
    copier.dispose();
});
