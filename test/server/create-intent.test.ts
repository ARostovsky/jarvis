import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIntent, parseIntent } from '../../src/server/create-intent.ts';

test('parseIntent keeps only a well-formed create answer', () => {
  assert.deepEqual(parseIntent('{"create":true,"name":"Blog","project":"/home/u/blog","notes":"/home/u/n"}'), { name: 'Blog', project: '/home/u/blog', notes: '/home/u/n' });
  assert.deepEqual(parseIntent('Sure:\n```json\n{"create":true,"name":" Blog "}\n```'), { name: 'Blog' });
  for (const bad of ['', 'nope', '{"create":false}', '{"create":"true","name":"x"}', '{"create":true}', '{"create":true,"name":""}', `{"create":true,"name":"${'x'.repeat(65)}"}`, '{"create":true,"name":"a\\nb"}', '{"create":true,"name":"a","project":5}', '{"create":true,"name":"a","notes":"/x\\u0000y"}', '[1]', 'null', '{"create":true,"name":{"a":1}}']) {
    assert.equal(parseIntent(bad), undefined, bad);
  }
});

test('createIntent passes the text as data and maps garbage to not-a-request', async () => {
  let seen = '';
  assert.deepEqual(await createIntent('make blog', async (system, prompt) => { seen = system + '|' + prompt; return '{"create":true,"name":"Blog"}'; }), { create: true, name: 'Blog' });
  assert.ok(seen.endsWith('|make blog'));
  assert.deepEqual(await createIntent('x'.repeat(5000), async (_s, p) => (assert.equal(p.length, 1000), 'garbage')), { create: false });
  await assert.rejects(createIntent('x', async () => { throw new Error('down'); }));
});
