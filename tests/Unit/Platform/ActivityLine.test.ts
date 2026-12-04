/**
 * ActivityLine::describe / compact and ThemeBuilder::build against the oracle
 * (port/oracle/probes/PlatformActivityLineProbeTest.php): every action with a few meta
 * variants, with and without a person and a subject, plus three palettes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';
import { Activity } from '@/server/models/Activity';
import { ActivityLine } from '@/server/support/Activity/ActivityLine';
import { ThemeBuilder } from '@/server/support/Theme/ThemeBuilder';

type Case = { action: string; variant: number; person: boolean; subject: boolean; details: unknown; plain: unknown };
type Palette = Parameters<typeof ThemeBuilder.build>[0];

// Read at runtime, not imported: 2.5 MB of JSON would otherwise be typed by every tsc run.
const fixture = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../fixtures/platform/activity_lines.json'), 'utf8')) as {
    variants: unknown[];
    cases: Case[];
    compact: Record<string, string>;
    themes: { args: unknown[]; css: string }[];
};

function activity(c: Case): Activity {
    const meta = fixture.variants[c.variant] as Record<string, unknown>;
    const a = new Activity();
    a.forceFill({
        action: c.action,
        subject: c.subject ? 'shop' : null,
        meta: Array.isArray(meta) || Object.keys(meta).length === 0 ? null : meta,
        user_id: c.person ? 1 : null,
    });
    return a;
}

test('every activity reads like PHP', () => {
    const wrong: unknown[] = [];
    for (const c of fixture.cases) {
        const details = ActivityLine.describe(activity(c), true);
        const plain = ActivityLine.describe(activity(c), false);
        const expected = { details: c.details, plain: c.plain ?? c.details };
        if (JSON.stringify({ details, plain }) !== JSON.stringify(expected)) wrong.push({ ...c, ours: { details, plain } });
    }
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(wrong).toHaveLength(0);
});

test('compact numbers read like PHP', () => {
    const ours = Object.fromEntries(Object.keys(fixture.compact).map((n) => [n, ActivityLine.compact(Number(n))]));
    expect(ours).toEqual(fixture.compact);
});

test('themes build the same css as PHP', () => {
    for (const theme of fixture.themes) {
        const [light, dark, font, fontImport, extra] = theme.args as [Palette, Palette, string | null, string | null, string];
        expect(ThemeBuilder.build(light, dark, font, fontImport, extra)).toBe(theme.css);
    }
});
