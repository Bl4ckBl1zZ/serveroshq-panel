/** resources/js/lib/blurIps.ts */
import { router } from '@/ui/lib/inertia';

// Settings › Profile › Blur IP addresses: every IP address on screen is blurred, for
// screenshots, streams and screen shares. Nothing on a page has to opt in. Text is
// blurred with a CSS highlight (::highlight(blurred-ip) in app.css), which never
// touches the DOM React renders; inputs holding an IP get a data attribute and blur until
// you click into them. Copying still copies the real address.

const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const IPV4 = `${OCTET}(?:\\.${OCTET}){3}`;
const HEX = '[0-9a-fA-F]{1,4}';
// Written out in full, or shortened with "::". Times (12:30:45), MAC addresses and
// Class::method don't match. A full stop after an address ends the sentence, not the address.
const IPV6 = [`(?:${HEX}:){7}${HEX}`, `${HEX}(?::${HEX}){0,6}::(?:${HEX}(?::${HEX}){0,6})?`, `::${HEX}(?::${HEX}){0,6}`].join('|');
const PATTERN = new RegExp(`(?<!\\w|\\d\\.)${IPV4}(?!\\w|\\.\\d)|(?<![\\w:.])(?:${IPV6})(?![\\w:]|\\.\\w)`, 'g');

/** Addresses that say nothing about anyone's servers, so they stay readable. */
const HARMLESS = /^(?:0\.0\.0\.0|127\.\d+\.\d+\.\d+|::1)$/;

/** Where the IP addresses are in a piece of text, as [start, end) offsets. */
export function findIps(text: string): [number, number][] {
    if (text.length < 3) return [];

    const found: [number, number][] = [];
    for (const match of text.matchAll(PATTERN)) {
        if (HARMLESS.test(match[0])) continue;
        found.push([match.index, match.index + match[0].length]);
    }

    return found;
}

const HIGHLIGHT = 'blurred-ip';
const FIELD = 'data-blur-ip';
/** On <html>: "waiting" from the server until this runs (the page is covered), then empty. */
const ROOT = 'data-blur-ips';
const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'TEMPLATE']);

let on = false;
let observer: MutationObserver | null = null;
let highlight: Highlight | null = null;
// Static ranges: the browser updates every live one on each DOM change, which made clearing a
// 10,000-line log take seconds. Text that changes is scanned again here anyway.
const ranges = new Map<Text, StaticRange[]>();

function forget(node: Text): void {
    const list = ranges.get(node);
    if (!list) return;
    for (const range of list) highlight?.delete(range);
    ranges.delete(node);
}

function scanText(node: Text): void {
    forget(node);
    if (!highlight || !node.isConnected) return;
    const parent = node.parentElement;
    if (!parent || SKIP.has(parent.tagName)) return;

    const found = findIps(node.data);
    if (found.length === 0) return;

    ranges.set(
        node,
        found.map(([start, end]) => {
            const range = new StaticRange({ startContainer: node, startOffset: start, endContainer: node, endOffset: end });
            highlight?.add(range);

            return range;
        }),
    );
}

function markField(field: HTMLInputElement | HTMLTextAreaElement): void {
    if (findIps(field.value).length > 0) field.setAttribute(FIELD, '');
    else field.removeAttribute(FIELD);
}

function isField(node: EventTarget | null): node is HTMLInputElement | HTMLTextAreaElement {
    return node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement;
}

function scan(root: Node): void {
    if (root instanceof Text) {
        scanText(root);
        return;
    }
    if (isField(root)) {
        markField(root);
        return;
    }
    if (!(root instanceof Element) || SKIP.has(root.tagName)) return;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) scanText(node as Text);
    root.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea').forEach(markField);
}

// Runs before the browser paints, so a new IP is blurred before it shows even once.
function onMutations(mutations: MutationRecord[]): void {
    // Text that left the page. Only looked for when something did: a log being followed mostly adds.
    if (mutations.some((mutation) => mutation.removedNodes.length > 0)) {
        for (const node of ranges.keys()) {
            if (!node.isConnected) forget(node);
        }
    }
    for (const { type, target, addedNodes } of mutations) {
        // React writes a controlled field's value to its `value` attribute, and a text area's to its text.
        if (isField(target)) markField(target);
        else if (type === 'characterData') {
            scan(target);
            if (isField(target.parentNode)) markField(target.parentNode);
        } else addedNodes.forEach(scan);
    }
}

function onInput(event: Event): void {
    if (isField(event.target)) markField(event.target);
}

function enable(): void {
    if (on) return;
    on = true;
    if (typeof CSS !== 'undefined' && 'highlights' in CSS) {
        highlight = new Highlight();
        CSS.highlights.set(HIGHLIGHT, highlight);
    }
    scan(document.body);
    observer = new MutationObserver(onMutations);
    observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['value'] });
    document.addEventListener('input', onInput, true);
    document.documentElement.setAttribute(ROOT, '');
}

function disable(): void {
    document.documentElement.removeAttribute(ROOT);
    if (!on) return;
    on = false;
    observer?.disconnect();
    observer = null;
    document.removeEventListener('input', onInput, true);
    if (highlight) CSS.highlights.delete(HIGHLIGHT);
    highlight = null;
    ranges.clear();
    document.querySelectorAll(`[${FIELD}]`).forEach((field) => field.removeAttribute(FIELD));
}

type Person = { id?: number; blur_ips?: boolean };

function person(props: Record<string, unknown>): Person | undefined {
    return (props.auth as { user?: Person | null } | undefined)?.user ?? undefined;
}

/** What someone chose in this tab. Pages kept from before (Back, a partial reload of one) still say the old setting. */
let chosen: { id: number; blur: boolean } | null = null;

/** Whether this page's person has their IP addresses blurred. */
export function blursIps(props: Record<string, unknown>): boolean {
    const user = person(props);

    return chosen !== null && chosen.id === user?.id ? chosen.blur : user?.blur_ips === true;
}

/** Turns blurring on or off straight away, before the setting has saved. */
export function setBlurIps(userId: number, blur: boolean): void {
    chosen = { id: userId, blur };
    if (blur) enable();
    else disable();
}

function fromPage(props: Record<string, unknown>): void {
    if (blursIps(props)) enable();
    else disable();
}

/**
 * Keeps blurring in step with the signed-in person's setting, page to page. Call it once React
 * has hydrated the page: marking a field earlier would be an attribute the server didn't send.
 * Returns what stops it.
 */
export function initializeBlurIps(initial: Record<string, unknown>): () => void {
    fromPage(initial);
    const stops = [router.on('navigate', (event) => fromPage(event.detail.page.props)), router.on('success', (event) => fromPage(event.detail.page.props))];

    return () => stops.forEach((stop) => stop());
}
