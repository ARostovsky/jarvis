// The global enabled flag of a pipeline spec ("Disabled everywhere"): the $DATA/pipeline-settings.json storage and the start guard. Only `false` is stored; a spec disabled everywhere cannot start, in any workspace, until the flag goes off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'jarvis-pipe-settings-')));
process.env.XDG_DATA_HOME = join(tmp, 'data');
const { resolvePipelinesConfig, setPipelinesConfig } = await import('../../src/pipeline/pipelines-config.ts');
const { testPipelinesConfig } = await import('../../e2e/runners-config-file.ts');
setPipelinesConfig(resolvePipelinesConfig(testPipelinesConfig(), []));
const { globalEnabledOf, setGlobalEnabled } = await import('../../src/pipeline/pipeline-settings.ts');
const { createPipelines } = await import('../../src/pipeline/pipeline-wiring.ts');

const file = join(tmp, 'data', 'jarvis', 'pipeline-settings.json');
const SPEC = `pipeline: demo
version: 2
source: {kind: list, items: [{id: i1, title: One}]}
goal: {done: all}
pool: 1
start: a
steps:
  a:
    agent: {name: wa, role: coder}
    workdir: none
    prompt: work {{item.id}}
    on: {verified: done, failed: escalate}
`;

// A wiring with no git, no watches: enough to start and see the guard.
const make = () => {
  const log: any[] = [];
  return { log, p: createPipelines({
    emit: (_t, e) => log.push(e),
    spawn: async () => "ag-1",
    stop: async () => {},
    costOf: () => undefined,
    reportsDir: (pid: string) => `/reports/${pid}`,
    data: () => tmp,
    notice: () => {},
  }) };
};
const spec = () => { const f = join(tmp, 'demo.yaml'); writeFileSync(f, SPEC); return f; };

test('every spec is enabled by default and only false is stored', async () => {
  assert.equal(globalEnabledOf('demo'), true);
  assert.equal(existsSync(file), false);
  setGlobalEnabled('demo', false);
  assert.equal(globalEnabledOf('demo'), false);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { globalEnabled: { demo: false } });
  setGlobalEnabled('other', false);
  setGlobalEnabled('demo', true); // true removes the key again
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { globalEnabled: { other: false } });
  assert.equal(globalEnabledOf('demo'), true);
  setGlobalEnabled('other', true);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {}); // an empty map is left out
});

test('start refuses a spec disabled everywhere with 409 and works again once it is enabled', async () => {
  const { p, log } = make();
  setGlobalEnabled('demo', false);
  try {
    await assert.rejects(p.start({ spec: spec() }), (e: any) => e.status === 409 && e.message === 'demo is disabled everywhere');
    assert.equal(log.length, 0); // nothing was logged, no agent started
  } finally { setGlobalEnabled('demo', true); }
  assert.match(await p.start({ spec: spec() }), /^started demo/);
  // a running pipeline of a spec that is disabled afterwards keeps running and resumes as before
  setGlobalEnabled('demo', false);
  try {
    assert.match(await p.pause('demo', undefined, 'you'), /paused demo/);
    assert.equal((await p.resume('demo')).status, 'running');
  } finally { setGlobalEnabled('demo', true); }
});
