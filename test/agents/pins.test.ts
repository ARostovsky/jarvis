import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pinsFile, addPin, updatePin, deletePin, reorderPins, listPins, MAX_PINS, MAX_TEXT, MAX_LABEL } from '../../src/agents/pins.ts';

function home() { const d = mkdtempSync(join(tmpdir(), 'jarvis-pin-test-')); process.env.XDG_CONFIG_HOME = d; return d; }
const status = (f: () => unknown) => { try { f(); } catch (e) { return (e as any).status; } return undefined; };

test('add, update, reorder and delete round-trip through the file', () => {
  const d = home();
  try {
    assert.deepEqual(listPins(), { pins: [], max: MAX_PINS });
    const a = addPin(undefined, { text: '  say hi  ', label: ' Hi ' }), b = addPin(undefined, { text: 'two\nlines' }), c = addPin(undefined, { text: 'three' });
    assert.match(a.id, /^pin-[0-9a-f]{8}$/);
    assert.deepEqual([a.text, a.label, b.label], ['say hi', 'Hi', '']);
    assert.equal(b.text, 'two\nlines');
    assert.equal(JSON.parse(readFileSync(pinsFile(), 'utf8')).version, 2);
    updatePin(undefined, a.id, { label: '' });
    assert.deepEqual(updatePin(undefined, a.id, { text: 'changed' }), { id: a.id, label: '', text: 'changed', side: 'right' });
    reorderPins(undefined, [c.id, 'nope', a.id]); // unknown ignored, b unlisted goes last
    assert.deepEqual(listPins().pins.map((p) => p.id), [c.id, a.id, b.id]);
    reorderPins(undefined, [b.id, c.id, a.id], { [b.id]: 'left', [a.id]: 'right', [c.id]: 'middle' }); // a bad side value changes nothing (the pin keeps the right side it was added with)
    assert.deepEqual(listPins().pins.map((p) => [p.id, p.side]), [[b.id, 'left'], [c.id, 'right'], [a.id, 'right']]);
    updatePin(undefined, b.id, { label: 'kept' });
    assert.equal(listPins().pins[0].side, 'left'); // an edit keeps the side
    reorderPins(undefined, [a.id, b.id, c.id]); // no sides given: they stay
    assert.deepEqual(listPins().pins.map((p) => p.side), ['right', 'left', 'right']);
    deletePin(undefined, a.id);
    assert.deepEqual(listPins().pins.map((p) => p.id), [b.id, c.id]);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('limits are refused with 400, an unknown id with 404', () => {
  const d = home();
  try {
    assert.equal(status(() => addPin(undefined, { text: '   ' })), 400);
    assert.equal(status(() => addPin(undefined, {})), 400);
    assert.equal(status(() => addPin(undefined, { text: 'x'.repeat(MAX_TEXT + 1) })), 400);
    assert.equal(status(() => addPin(undefined, { text: 'x', label: 'l'.repeat(MAX_LABEL + 1) })), 400);
    assert.doesNotThrow(() => addPin(undefined, { text: 'x'.repeat(MAX_TEXT), label: 'l'.repeat(MAX_LABEL) }));
    const p = listPins().pins[0];
    assert.equal(status(() => updatePin(undefined, p.id, { text: '' })), 400);
    assert.equal(status(() => updatePin(undefined, 'pin-nope', { text: 'x' })), 404);
    assert.equal(status(() => deletePin(undefined, 'pin-nope')), 404);
    for (let i = 1; i < MAX_PINS; i++) addPin(undefined, { text: `p${i}` });
    assert.equal(status(() => addPin(undefined, { text: 'one too many' })), 400);
    assert.equal(listPins().pins.length, MAX_PINS);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('a corrupt or wrong-shaped file reads as empty and is set aside, not overwritten, by the next change; no temp file is left', () => {
  const d = home();
  try {
    mkdirSync(dirname(pinsFile()), { recursive: true });
    writeFileSync(pinsFile(), '{ not json');
    assert.deepEqual(listPins().pins, []);
    assert.equal(readFileSync(pinsFile(), 'utf8'), '{ not json');
    writeFileSync(pinsFile(), JSON.stringify({ version: 1, pins: [{ id: 'pin-1', text: 'ok' }, { id: 5, text: 'bad' }, { id: 'pin-2', text: '  ' }, null] }));
    assert.deepEqual(listPins().pins, [{ id: 'pin-1', label: '', text: 'ok', side: 'right' }]);
    const long = 'x'.repeat(MAX_TEXT + 1);
    writeFileSync(pinsFile(), JSON.stringify({ version: 1, pins: [{ id: 'a', text: 'one', label: 'l'.repeat(60) }, { id: 'a', text: 'dup' }, { id: 'b', text: long }, { id: 'c', text: ' two ' }] }));
    assert.deepEqual(listPins().pins, [{ id: 'a', label: 'l'.repeat(MAX_LABEL), text: 'one', side: 'right' }, { id: 'c', label: '', text: 'two', side: 'right' }]);
    writeFileSync(pinsFile(), '{ not json');
    addPin(undefined, { text: 'new' });
    const names = readdirSync(dirname(pinsFile())).sort();
    assert.equal(names.length, 2);
    assert.equal(names[0], 'pins.json');
    assert.match(names[1], /^pins\.json\.bad-\d+$/);
    assert.equal(readFileSync(join(dirname(pinsFile()), names[1]), 'utf8'), '{ not json');
    assert.deepEqual(listPins().pins.map((p) => p.text), ['new']);
    addPin(undefined, { text: 'again' }); // a valid file is not set aside
    assert.equal(readdirSync(dirname(pinsFile())).length, 2);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('a version 1 file reads as the global list and is written as version 2 by the next change', () => {
  const d = home();
  try {
    mkdirSync(dirname(pinsFile()), { recursive: true });
    writeFileSync(pinsFile(), JSON.stringify({ version: 1, pins: [{ id: 'pin-1', label: 'One', text: 'one' }] }));
    assert.deepEqual(listPins().pins, [{ id: 'pin-1', label: 'One', text: 'one', side: 'right' }]);
    assert.deepEqual(listPins('/repo/a').pins, []);
    addPin('/repo/a', { text: 'for a' });
    const j = JSON.parse(readFileSync(pinsFile(), 'utf8'));
    assert.equal(j.version, 2);
    assert.deepEqual(j.pins.map((p: any) => p.id), ['pin-1']);
    assert.deepEqual(Object.keys(j.projects), ['/repo/a']);
    assert.deepEqual(readdirSync(dirname(pinsFile())), ['pins.json']);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('each project has its own list; a workspace without a project uses the global one; changes stay in their list', () => {
  const d = home();
  try {
    const g = addPin(undefined, { text: 'global' }), a1 = addPin('/repo/a', { text: 'a1' }), a2 = addPin('/repo/a', { text: 'a2' }), b = addPin('/repo/b', { text: 'b1' });
    assert.deepEqual(listPins().pins.map((p) => p.text), ['global']);
    assert.deepEqual(listPins('/repo/a').pins.map((p) => p.text), ['a1', 'a2']);
    assert.deepEqual(listPins('/repo/b').pins.map((p) => p.text), ['b1']);
    assert.deepEqual(listPins('/repo/new').pins, []); // a new project starts empty, the global list is not copied
    updatePin('/repo/a', a1.id, { text: 'a1 changed' });
    reorderPins('/repo/a', [a2.id, a1.id]);
    assert.deepEqual(listPins('/repo/a').pins.map((p) => p.text), ['a2', 'a1 changed']);
    assert.equal(status(() => updatePin('/repo/b', a1.id, { text: 'x' })), 404); // an id of another list is unknown here
    assert.equal(status(() => deletePin('/repo/b', a2.id)), 404);
    assert.equal(status(() => deletePin(undefined, a2.id)), 404);
    deletePin('/repo/a', a2.id);
    assert.deepEqual(listPins('/repo/a').pins.map((p) => p.text), ['a1 changed']);
    assert.deepEqual([listPins().pins.map((p) => p.id), listPins('/repo/b').pins.map((p) => p.id)], [[g.id], [b.id]]);
    for (let i = 1; i < MAX_PINS; i++) addPin('/repo/b', { text: `p${i}` });
    assert.equal(status(() => addPin('/repo/b', { text: 'too many' })), 400);
    assert.doesNotThrow(() => addPin('/repo/a', { text: 'the limit is per list' }));
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('a change rewrites only its own list: other lists and unknown fields survive as they are', () => {
  const d = home();
  try {
    const long = Array.from({ length: MAX_PINS + 5 }, (_, i) => ({ id: `o${i}`, label: 'l'.repeat(MAX_LABEL + 10), text: `t${i}`, extra: i }));
    mkdirSync(dirname(pinsFile()), { recursive: true });
    writeFileSync(pinsFile(), JSON.stringify({ version: 2, note: 'mine', pins: [{ id: 'g1', label: '', text: 'g', color: 'red' }], projects: { other: long, mine: [{ id: 'm1', label: 'a', text: 'b', color: 'blue' }] } }));
    addPin('mine', { text: 'new' });
    updatePin('mine', 'm1', { text: 'changed' });
    const j = JSON.parse(readFileSync(pinsFile(), 'utf8'));
    assert.deepEqual(j.projects.other, long);
    assert.equal(j.note, 'mine');
    assert.deepEqual(j.pins, [{ id: 'g1', label: '', text: 'g', color: 'red' }]);
    assert.deepEqual(j.projects.mine[0], { id: 'm1', label: 'a', text: 'changed', color: 'blue' });
    assert.equal(j.projects.mine.length, 2);
    deletePin(undefined, 'g1');
    assert.deepEqual(JSON.parse(readFileSync(pinsFile(), 'utf8')).projects.other, long);
    assert.equal(listPins('other' as any).pins.length, MAX_PINS); // a read still applies the limits
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('a file with a version above 2 is refused with 409 and left untouched', () => {
  const d = home();
  try {
    mkdirSync(dirname(pinsFile()), { recursive: true });
    const body = JSON.stringify({ version: 3, pins: [{ id: 'g1', text: 'g' }], projects: {}, fancy: true });
    writeFileSync(pinsFile(), body);
    assert.equal(status(() => addPin(undefined, { text: 'x' })), 409);
    assert.equal(status(() => updatePin(undefined, 'g1', { text: 'x' })), 409);
    assert.equal(status(() => deletePin(undefined, 'g1')), 409);
    assert.equal(status(() => reorderPins(undefined, ['g1'])), 409);
    assert.equal(readFileSync(pinsFile(), 'utf8'), body);
    assert.deepEqual(readdirSync(dirname(pinsFile())), ['pins.json']);
  } finally { rmSync(d, { recursive: true, force: true }); }
});
