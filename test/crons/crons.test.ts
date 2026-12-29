import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCrons, MAX_CRONS, type Cron, type CronInput } from '../../src/crons/crons.ts';
import { createPanels, type Panel } from '../../src/panels/panels.ts';

// The clock is a mutable value the tests step by hand; no timer is ever armed (timers: false).
const rig = (opts: { file: string; t0?: number; onFire?: (c: Cron) => void }) => {
  let t = opts.t0 ?? new Date(2026, 11, 27, 10, 0, 0).getTime();
  const fired: string[] = [];
  const panelsLast = new Map<string, Panel>();
  const events: any[] = [];
  const panels = createPanels((type, data) => events.push({ type, ...data }), panelsLast);
  const crons = createCrons({
    file: opts.file, panels, defaultAgent: 'arbiter', knows: (id) => id === 'arbiter' || /^worker/.test(id),
    onFire: (c) => { fired.push(c.id); opts.onFire?.(c); }, now: () => t, timers: false,
  });
  return { crons, fired, events, panelsLast, panels, advance: (ms: number) => { t += ms; return t; }, now: () => t };
};
const tmp = () => mkdtempSync(join(tmpdir(), 'jarvis-crons-'));
const okInput = (o: Partial<CronInput> = {}): CronInput => ({ cron: '*/15 * * * *', prompt: 'check the fleet', ...o });
const panelOf = (r: ReturnType<typeof rig>) => r.panelsLast.get('crons')?.data as { crons: any[] } | undefined;

test('create validates every field and refuses with a one-line reason', () => {
  const r = rig({ file: join(tmp(), 'crons.json') });
  const refuse = (i: CronInput, word: string) => assert.throws(() => r.crons.create(i), (e: Error) => e.message.includes(word));
  refuse({ ...okInput(), cron: '*/15 * *' }, 'expected 5 fields');
  refuse({ ...okInput(), cron: '60 * * * *' }, 'out of range');
  refuse({ ...okInput(), cron: '0 0 30 2 *' }, 'fires on no day within a year');
  refuse({ ...okInput(), prompt: '  ' }, 'prompt');
  refuse({ ...okInput(), prompt: 'x'.repeat(4001) }, 'over 4000 characters');
  refuse({ ...okInput(), description: 5 as unknown as string }, 'description');
  refuse({ ...okInput(), description: 'x'.repeat(201) }, 'description');
  refuse({ ...okInput(), agent: 'nobody' }, 'no agent "nobody"');
  refuse({ ...okInput(), agent: '' }, 'agent');
  refuse({ ...okInput(), recurring: 'yes' as unknown as boolean }, 'recurring');
  const c = r.crons.create(okInput({ agent: 'worker-1' }));
  assert.match(c.id, /^cron-[0-9a-f]{8}$/);
  assert.equal(c.agent, 'worker-1');
  assert.equal(c.recurring, true); // the default
  const d = r.crons.create(okInput({ recurring: false }));
  assert.equal(d.recurring, false);
  assert.equal(d.agent, 'arbiter'); // the default target
});

test('a cron is stored in the file, and a fresh store loads it back', () => {
  const file = join(tmp(), 'crons.json');
  const r = rig({ file });
  const c = r.crons.create(okInput({ prompt: 'tick hello' }));
  const j = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(j.version, 1);
  assert.equal(j.crons.length, 1);
  assert.equal(j.crons[0].prompt, 'tick hello');
  const again = rig({ file });
  assert.equal(again.crons.list().length, 1);
  assert.equal(again.crons.list()[0].id, c.id);
});

test('the optional description: stored, shown in the panel, set and cleared by update', () => {
  const file = join(tmp(), 'crons.json');
  const r = rig({ file });
  assert.equal(r.crons.create(okInput()).description, undefined); // absent by default, like every pre-field cron
  const c = r.crons.create(okInput({ description: '  the morning note  ' }));
  assert.equal(c.description, 'the morning note'); // trimmed
  const panel = panelOf(r)!.crons; // the panel row carries the note in its own cell, never carries the key when absent
  assert.equal(panel.find((x) => x.id === c.id)?.description, 'the morning note');
  assert.ok(panel.some((x) => x.description === undefined));
  const again = rig({ file });
  assert.equal(again.crons.list().find((x) => x.id === c.id)?.description, 'the morning note'); // survives the file round trip
  assert.equal(r.crons.update(c.id, { description: 'v2 note' }).description, 'v2 note');
  assert.equal(r.crons.update(c.id, { description: '  ' }).description, undefined); // an emptied note clears it
  assert.throws(() => r.crons.update(c.id, { description: 'x'.repeat(201) }), /description/);
  // The UI's description edit PATCHes only { ws, description }: the record must come back with the
  // note and nothing else moved, least of all recurring, whose silent false deletes the cron at its
  // next fire (the lost-cron bug: a description edit may never arm that).
  const keptBack = r.crons.create(okInput({ cron: '0 9 * * *', description: 'the note' }));
  const before = { ...r.crons.list().find((x) => x.id === keptBack.id)! };
  const noted = r.crons.update(keptBack.id, { ws: 'ws', description: 'the ui note' } as unknown as Partial<CronInput>);
  assert.equal(noted.description, 'the ui note');
  const after = r.crons.list().find((x) => x.id === keptBack.id)!;
  assert.equal(after.description, 'the ui note');
  assert.equal(after.cron, before.cron);
  assert.equal(after.prompt, before.prompt);
  assert.equal(after.agent, before.agent);
  assert.equal(after.recurring, before.recurring); // still recurring: the edit armed no one-shot
  assert.equal(after.nextDue, before.nextDue); // the schedule did not move
  const reloaded = rig({ file }).crons.list().find((x) => x.id === keptBack.id)!; // the file round trip
  assert.equal(reloaded.description, 'the ui note');
  assert.equal(reloaded.recurring, true);
});

test('tick fires what is due, records the fire and resumes the schedule from the fire moment', () => {
  const r = rig({ file: join(tmp(), 'crons.json') });
  const c = r.crons.create(okInput({ cron: '*/15 * * * *' })); // next due 10:15
  assert.equal(new Date(c.nextDue).getMinutes(), 15);
  r.crons.tick(); // nothing due at 10:00
  assert.deepEqual(r.fired, []);
  r.crons.tick(r.advance(15 * 60_000)); // 10:15
  assert.deepEqual(r.fired, [c.id]);
  const after = r.crons.list()[0];
  assert.equal(new Date(after.lastFired!).getMinutes(), 15);
  assert.equal(new Date(after.nextDue).getMinutes(), 30); // 10:30, not the stale plan from before the fire
  // The panel shows the fire; the log holds it (the panel event is never logged, the store file is).
  assert.equal(panelOf(r)?.crons[0].lastFired, after.lastFired);
  assert.ok(r.events.every((e) => e.type === 'panel')); // no persisted cron events from the store itself
});

test('a schedule that fell due during downtime fires once, not once per missed slot', () => {
  const file = join(tmp(), 'crons.json');
  // A cron due three intervals ago on disk.
  const t0 = new Date(2026, 11, 27, 10, 0, 0).getTime();
  writeFileSync(file, JSON.stringify({ version: 1, crons: [{ id: 'cron-aaaaaaaa', cron: '*/15 * * * *', prompt: 'tick', agent: 'arbiter', recurring: true, createdAt: t0, nextDue: t0 - 45 * 60_000 }] }));
  const r = rig({ file, t0 });
  r.crons.start();
  assert.deepEqual(r.fired, []); // start staggers the catch-up fire, it is not immediate
  r.crons.tick(r.now() + 2500); // the staggered due time
  assert.deepEqual(r.fired, ['cron-aaaaaaaa']);
  const after = r.crons.list()[0];
  assert.equal(new Date(after.lastFired!).getHours(), 10); // fired now, once
  assert.equal(new Date(after.nextDue).getMinutes(), 15); // and resumes the normal plan from now
  // A one-shot past due fires once and deletes itself.
  const file2 = join(tmp(), 'crons.json');
  writeFileSync(file2, JSON.stringify({ version: 1, crons: [{ id: 'cron-bbbbbbbb', cron: '0 9 * * *', prompt: 'once', agent: 'arbiter', recurring: false, createdAt: t0, nextDue: t0 - 3600_000 }] }));
  const r2 = rig({ file: file2, t0 });
  r2.crons.start();
  r2.crons.tick(r2.now() + 2500);
  assert.deepEqual(r2.fired, ['cron-bbbbbbbb']);
  assert.deepEqual(r2.crons.list(), []);
  assert.equal(JSON.parse(readFileSync(file2, 'utf8')).crons.length, 0); // the spend entry is gone from the file too
});

test('start staggers the catch-up fires of several overdue crons', () => {
  const file = join(tmp(), 'crons.json');
  const t0 = new Date(2026, 11, 27, 10, 0, 0).getTime();
  const due = (id: string) => ({ id, cron: '*/5 * * * *', prompt: 'p', agent: 'arbiter', recurring: true, createdAt: t0, nextDue: t0 - 60_000 });
  writeFileSync(file, JSON.stringify({ version: 1, crons: [due('cron-aaaaaaaa'), due('cron-bbbbbbbb'), due('cron-cccccccc')] }));
  const r = rig({ file, t0 });
  r.crons.start();
  r.crons.tick(r.now() + 100); // the first overdue cron fires at once
  assert.deepEqual(r.fired, ['cron-aaaaaaaa']);
  r.crons.tick(r.advance(1900)); // the second slot (2 s after start) is not up yet
  assert.deepEqual(r.fired, ['cron-aaaaaaaa']);
  r.crons.tick(r.advance(100));
  assert.deepEqual(r.fired, ['cron-aaaaaaaa', 'cron-bbbbbbbb']);
  r.crons.tick(r.advance(2000));
  assert.deepEqual(r.fired, ['cron-aaaaaaaa', 'cron-bbbbbbbb', 'cron-cccccccc']);
});

test('a recurring cron that can fire on no day after this fire is removed at that fire', () => {
  const file = join(tmp(), 'crons.json');
  // Feb 29 is the only match; the fire lands on one and the next one is four years out.
  const t0 = new Date(2027, 1, 28, 23, 58, 0).getTime();
  const r = rig({ file, t0 });
  const c = r.crons.create(okInput({ cron: '0 0 29 2 *' }));
  assert.equal(new Date(c.nextDue).getTime(), new Date(2028, 1, 29, 0, 0).getTime());
  r.crons.tick(c.nextDue);
  assert.deepEqual(r.fired, [c.id]);
  assert.deepEqual(r.crons.list(), []); // removed at its last fire, not kept as a zombie
});

test('update changes fields, re-checks them and restarts a changed schedule from now', () => {
  const r = rig({ file: join(tmp(), 'crons.json') });
  const c = r.crons.create(okInput({ cron: '0 9 * * *' }));
  const due0 = c.nextDue;
  const kept = r.crons.update(c.id, { prompt: 'new words' });
  assert.equal(kept.prompt, 'new words');
  assert.equal(kept.nextDue, due0); // a prompt change moves nothing
  const moved = r.crons.update(c.id, { cron: '*/10 * * * *' });
  assert.equal(new Date(moved.nextDue).getMinutes() - new Date(r.now()).getMinutes(), 10); // from now
  assert.throws(() => r.crons.update(c.id, { cron: '61 * * * *' }), /out of range/);
  assert.throws(() => r.crons.update(c.id, { agent: 'ghost' }), /no agent/);
  assert.throws(() => r.crons.update('cron-00000000', {}), (e: Error) => (e as { status?: number }).status === 404);
  // A cron whose target died since can still be reprompted.
  const gone = r.crons.create(okInput({ agent: 'worker-9', cron: '0 8 * * *' }));
  assert.equal(r.crons.update(gone.id, { prompt: 'still fine' }).prompt, 'still fine');
});

test('remove deletes the cron and the tick it queued for a stopped agent', () => {
  const r = rig({ file: join(tmp(), 'crons.json') });
  const c = r.crons.create(okInput({ agent: 'worker-1' }));
  r.crons.queue(c, `[cron ${c.id}] hello`);
  r.crons.remove(c.id);
  assert.equal(r.crons.takeQueued('worker-1'), undefined); // the pending tick went with it
  assert.throws(() => r.crons.remove(c.id), (e: Error) => (e as { status?: number }).status === 404);
  assert.equal(panelOf(r), undefined); // the panel is gone when the last cron goes
});

test('a fire a target cannot take is queued, latest per cron, and delivered at its next message', () => {
  const r = rig({ file: join(tmp(), 'crons.json') });
  const a = r.crons.create(okInput({ agent: 'worker-1', cron: '*/5 * * * *' }));
  const b = r.crons.create(okInput({ agent: 'worker-1', cron: '*/5 * * * *', prompt: 'second' }));
  // The delivery layer (agents.ts) queues what the target cannot take; here the test plays that role.
  r.crons.tick(r.now() + 5 * 60_000);
  for (const c of r.crons.list()) r.crons.queue(c, `[cron ${c.id}] ${c.prompt}`);
  r.crons.tick(r.now() + 5 * 60_000); // a second fire replaces each cron's tick with the newer prompt
  for (const c of r.crons.list()) r.crons.queue(c, `[cron ${c.id}] ${c.prompt}`);
  const text = r.crons.takeQueued('worker-1');
  assert.ok(text!.includes('check the fleet') && text!.includes('second'));
  assert.equal(r.crons.takeQueued('worker-1'), undefined); // taking clears
  assert.equal(r.crons.takeQueued('arbiter'), undefined); // another agent's ticks stay put
  const once = r.crons.create(okInput({ agent: 'worker-1', cron: '*/5 * * * *', recurring: false }));
  r.crons.queue(once, `[cron ${once.id}] one-shot`);
  r.crons.tick(r.crons.list().find((c) => c.id === once.id)!.nextDue); // fires and deletes itself
  assert.ok(r.crons.takeQueued('worker-1')!.includes('one-shot')); // its fired tick still delivers
});

test('a corrupt file is moved aside and starts empty; one bad entry does not sink the good ones', () => {
  const dir = tmp();
  const file = join(dir, 'crons.json');
  writeFileSync(file, 'not json at all');
  const r = rig({ file });
  assert.deepEqual(r.crons.list(), []);
  assert.ok(readdirSync(dir).some((f) => f.startsWith('crons.json.bad-'))); // kept, not deleted
  const file2 = join(dir, 'crons.json');
  const good = { id: 'cron-aaaaaaaa', cron: '*/5 * * * *', prompt: 'good', agent: 'arbiter', recurring: true, createdAt: 1, nextDue: 2 };
  writeFileSync(file2, JSON.stringify({ version: 1, crons: [good, { id: 'cron-bbbbbbbb', cron: 'oops * * * *', prompt: 'bad expr', agent: 'arbiter', recurring: true, createdAt: 1, nextDue: 2 }, { id: 'cron-cccccccc', prompt: 'no schedule', agent: 'arbiter', recurring: true, createdAt: 1, nextDue: 2 }] }));
  const r2 = rig({ file: file2 });
  const l = r2.crons.list();
  assert.equal(l.length, 1);
  assert.equal(l[0].id, 'cron-aaaaaaaa'); // the schema-failed entry and the unparsable one are gone
  // A duplicate id keeps the first entry.
  writeFileSync(file2, JSON.stringify({ version: 1, crons: [good, { ...good, prompt: 'second copy' }] }));
  assert.equal(rig({ file: file2 }).crons.list()[0].prompt, 'good');
  // Over the cap: the first MAX_CRONS run.
  const many = Array.from({ length: MAX_CRONS + 3 }, (_, i) => ({ id: `cron-${String(i).padStart(8, '0')}`, cron: '*/5 * * * *', prompt: `p${i}`, agent: 'arbiter', recurring: true, createdAt: 1, nextDue: 2 }));
  writeFileSync(file2, JSON.stringify({ version: 1, crons: many }));
  assert.equal(rig({ file: file2 }).crons.list().length, MAX_CRONS);
});

test('a file with a newer version is never touched: reads and writes are refused', () => {
  const file = join(tmp(), 'crons.json');
  writeFileSync(file, JSON.stringify({ version: 2, crons: [] }));
  const r = rig({ file });
  assert.throws(() => r.crons.list(), (e: Error) => (e as { status?: number }).status === 409 && /newer version/.test(e.message));
  assert.throws(() => r.crons.create(okInput()), /newer version/);
  const before = readFileSync(file, 'utf8');
  assert.throws(() => r.crons.create(okInput()), /newer version/);
  assert.equal(readFileSync(file, 'utf8'), before); // untouched
});

test('the workspace holds at most MAX_CRONS crons', () => {
  const r = rig({ file: join(tmp(), 'crons.json') });
  for (let i = 0; i < MAX_CRONS; i++) r.crons.create({ cron: '*/5 * * * *', prompt: `p${i}` });
  assert.throws(() => r.crons.create(okInput()), new RegExp(`at most ${MAX_CRONS} crons`));
});
