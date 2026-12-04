/**
 * The machine readme against PHP: facts, hash, the panel's words, the Markdown
 * and the page's `readme` prop for tests/Feature/MachineReadmeTest.php's
 * readmeMachine() at 2026-12-03 10:00 UTC
 * (port/oracle/probes/ReadmeFactsProbeTest.php -> tests/fixtures/readme/).
 */
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { Carbon } from '@/server/laravel/carbon';
import { now } from '@/server/laravel/clock';
import type { Machine } from '@/server/models/Machine';
import type { User } from '@/server/models/User';
import { Queue } from '@/server/queue';
import { ReadmeFacts } from '@/server/support/Machines/Readme/ReadmeFacts';
import { ReadmeMarkdown } from '@/server/support/Machines/Readme/ReadmeMarkdown';
import { ReadmeWords } from '@/server/support/Machines/Readme/ReadmeWords';
import { MachineFactory, WorkspaceFactory } from '@tests/factories';
import { actingAs, travelTo } from '@tests/harness';
import { readmeMachine } from '../../Feature/MachineReadme.helpers';
import bare from '../../fixtures/readme/readme-facts-bare.json';
import facts from '../../fixtures/readme/readme-facts.json';
import page from '../../fixtures/readme/readme-page.json';
import pageAgain from '../../fixtures/readme/readme-page-again.json';

const AT = '2026-12-03T10:00:00Z';

/** Through JSON, as the page and the fixtures see it. */
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;

test('readme facts, hash, panel words and Markdown match PHP', async () => {
    travelTo(Carbon.parse(AT));
    Queue.fake();
    const [workspace, web] = await readmeMachine();
    const built = await new ReadmeFacts().build(web);
    const words = ReadmeWords.panel(built);

    expect(json(built)).toEqual(facts.facts);
    expect(ReadmeWords.hash(built)).toBe(facts.hash);
    expect(json(words)).toEqual(facts.panel);
    expect(ReadmeMarkdown.render(built, words, null)).toBe(facts.markdown);
    expect(ReadmeMarkdown.render(built, words, now().subMinutes(5))).toBe(facts.markdownAt);

    const owner = (await workspace.related<User>('owner')) as User;
    (await actingAs(owner).get(workspace.url(`/machines/${web.id}/readme`))).assertInertia((p) => p.where('readme', page));
    (await actingAs(owner).get(workspace.url(`/machines/${web.id}/readme`))).assertInertia((p) => p.where('readme', pageAgain));
});

test('readme facts for a bare machine match PHP', async () => {
    travelTo(Carbon.parse(AT));
    const workspace = await WorkspaceFactory.new().create();
    // The fixture's factory drew Linode.
    const machine = await MachineFactory.new().for(workspace).create({ name: 'bare-1', provider: 'Linode' });
    await machine
        .forceFill({
            uid: randomUUID(),
            last_seen_at: now(),
            backup_schedule: 'off',
            inventory: {
                scanned_at: now().getTimestamp(),
                complete: true,
                listeners: [],
                services: [{ key: 'systemd:redis-server.service', name: 'redis-server', kind: 'cache', manager: 'systemd', status: 'running', ports: [6379], details: [] }],
            },
        })
        .save();
    const built = await new ReadmeFacts().build((await machine.fresh()) as Machine);
    const words = ReadmeWords.panel(built);

    expect(json(built)).toEqual(bare.facts);
    expect(ReadmeWords.hash(built)).toBe(bare.hash);
    expect(json(words)).toEqual(bare.panel);
    expect(ReadmeMarkdown.render(built, words, null)).toBe(bare.markdown);
});
