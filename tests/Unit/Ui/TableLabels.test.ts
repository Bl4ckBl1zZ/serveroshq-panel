import { createRequire } from 'node:module';
import { expect, test } from 'vitest';
import { labelCells } from '@/ui/lib/tableLabels';

// jsdom ships no types, hence the require.
const { JSDOM } = createRequire(import.meta.url)('jsdom');

function table(html: string): HTMLTableElement {
    return new JSDOM(`<table>${html}</table>`).window.document.querySelector('table')!;
}

test('each cell gets its column’s name, over columns a header or a cell spans', () => {
    const el = table(
        '<thead><tr><th>Name</th><th colspan="2">CPU</th><th>Ports</th></tr></thead>' +
            '<tbody><tr><td>web</td><td>4%</td><td>8%</td><td>443</td></tr><tr><td colspan="3">All</td><td>80</td></tr></tbody>',
    );
    labelCells(el);

    expect([...el.querySelectorAll('td')].map((cell) => cell.dataset.label)).toEqual(['Name', 'CPU', 'CPU', 'Ports', 'Name', 'Ports']);
});

test('a cell of only buttons has no name, and one that says only a dash is left off the card until it has a figure', () => {
    const el = table('<thead><tr><th>CPU</th><th>Actions</th></tr></thead><tbody><tr><td>–</td><td><button></button></td></tr></tbody>');
    labelCells(el);
    const [cpu, actions] = el.querySelectorAll('td');

    expect(cpu.dataset.blank).toBe('');
    expect(actions.dataset.label).toBe('');

    cpu.textContent = '4%';
    labelCells(el);
    expect('blank' in cpu.dataset).toBe(false);
    expect(cpu.dataset.label).toBe('CPU');
});
