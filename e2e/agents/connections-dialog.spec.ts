import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { test, expect, post, uniq, writeConnections, createWs, say, open, events, type Page } from '../helpers.ts';

// The rebuilt Connections dialog (plan 3.12, mockup F1, the Q24-B Squads General sections): master-detail
// with rich list rows and the dot legend, four named form sections (Identity, Endpoint, Models, Effort
// map), one-line model rows with the labeled Context limits expander (percent inputs, preset chips, live
// token counts), TEST CONNECTION beside the Base URL and API key with the inline answer, the middle-
// truncated Base URL, read-only harness text, per-model inline results with the cache fields in the row
// tooltip, the disabled ADD while a form is open, and the dirty-close ask. The spec replaces the whole
// connections file, so its tests run one after another, never in parallel.
test.describe.configure({ mode: 'serial' });

const KEY = 'sk-e2e-dialog-0123456789abcd';
type Hit = { model?: string; auth?: string };

// A fake gateway: answers POST /v1/messages when the bearer key matches, 401 otherwise; reports cache token counts.
async function gateway() {
  const hits: Hit[] = [];
  const srv: Server = createServer((req, res) => {
    let b = ''; req.on('data', (x) => (b += x)).on('end', () => {
      const j = (() => { try { return JSON.parse(b); } catch { return {}; } })();
      hits.push({ model: j.model, auth: req.headers.authorization });
      if (req.headers.authorization !== `Bearer ${KEY}`) return void res.writeHead(401, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'invalid key' } }));
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ model: j.model, content: [{ type: 'text', text: 'ok' }], usage: { cache_creation_input_tokens: 5, cache_read_input_tokens: 2 } }));
    });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  return { url: `http://127.0.0.1:${(srv.address() as any).port}`, hits, close: () => srv.close() };
}

const MODELS = [
  { id: 'qwen3-max', capabilities: { vision: false }, contextWindow: 200000, reset: { softPercent: 50, hardPercent: 75 }, pricing: { inputUsdPerMtok: 0.5, outputUsdPerMtok: 2 } },
  { id: 'vision-model', capabilities: { vision: true } },
];

const dlg = (page: Page) => page.locator('#connections');
const openDlg = async (page: Page) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('menuitem', { name: 'Connections…' }).click();
  await expect(dlg(page)).toBeVisible();
};

test.afterAll(() => { writeConnections([]); }); // leave nothing for the specs after this one on the same server

test('the built-in login row and the empty state; ADD CONNECTION opens the form and disables itself with the tooltip', async ({ page }) => {
  writeConnections([]);
  await openDlg(page);
  await expect(dlg(page).locator('.cd-row.login .cd-name')).toHaveText('Anthropic login');
  // the mockup F1 row: the model count after "Built in", the right side reads "Used by default"
  await expect(dlg(page).locator('.cd-row.login .cd-m2')).toHaveText('Built in, 3 models');
  await expect(dlg(page).locator('.cd-row.login .cd-used')).toHaveText('Used by default');
  await expect(dlg(page).locator('#connList .cd-empty')).toHaveText('No other connections yet. ADD CONNECTION links a LiteLLM gateway.');
  // the dot legend at the sidebar bottom (Q24 B)
  await expect(dlg(page).locator('#connList .cd-legend')).toHaveText('reachable at last check');
  // the empty state keeps a CLOSE in the footer (mockup F10); it closes the dialog
  const close = dlg(page).locator('.dlg-foot').getByRole('button', { name: 'CLOSE' });
  await expect(close).toBeVisible();
  await close.click();
  await expect(dlg(page)).not.toBeVisible();
  await openDlg(page);
  const add = dlg(page).locator('.cd-add');
  await add.click();
  await expect(dlg(page).getByLabel('Name')).toBeFocused();
  // the add-wipe bug fix: ADD is disabled and dimmed while the form is open, the tooltip names the way out
  await expect(add).toBeDisabled();
  await expect(add).toHaveAttribute('title', 'Save or cancel the open form first.');
  await dlg(page).getByLabel('Name').fill('Half written');
  await add.click({ force: true }); // a click on the disabled button must not wipe the form
  await expect(dlg(page).getByLabel('Name')).toHaveValue('Half written');
  await expect(dlg(page).getByLabel('Base URL')).toHaveValue('');
  // no models, nothing to test: the button is hidden until a model row exists (mockup F10 card 6)
  await expect(dlg(page).getByRole('button', { name: 'TEST CONNECTION' })).toBeHidden();
  await dlg(page).getByRole('button', { name: 'ADD MODEL' }).click();
  await expect(dlg(page).getByRole('button', { name: 'TEST CONNECTION' })).toBeVisible();
});

// The Anthropic login pane (Q52 B): the row click opens read-only identity rows plus an editable Settings
// block (effort map, per-model context limits); SAVE persists only the Settings block into the login record,
// which is never a stored connection.
test('the Anthropic login row opens its pane: read-only identity, editable settings, save roundtrip', async ({ page }) => {
  writeConnections([{ id: 'e2e-lg', name: 'Beside gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: MODELS, effortMap: {} }]);
  await openDlg(page);
  await dlg(page).locator('.cd-row.login').click();
  // the pane title row: the login's own dot (the '' key, whatever the shared server last saw through it) and the Built in chip
  await expect(dlg(page).locator('.dlg-sub')).toHaveText('Anthropic login');
  await expect(dlg(page).locator('.lg-name')).toHaveText('Anthropic login');
  await expect(dlg(page).locator('.lg-head .hdot')).toHaveClass(/^hdot( ok| minor| major)?$/);
  await expect(dlg(page).locator('.lg-head .chip')).toHaveText('Built in');
  // identity: read-only fact rows, never form fields (option C was rejected: no disabled name/URL/key inputs)
  const pane = dlg(page).locator('#connDetail');
  for (const t of ['Your own Claude CLI login; not a stored connection', 'Claude Code', 'haiku, sonnet, opus', 'every squad that picks no connection'])
    await expect(pane).toContainText(t);
  await expect(dlg(page).getByLabel('Name')).toHaveCount(0);
  await expect(dlg(page).getByLabel('Base URL')).toHaveCount(0);
  await expect(dlg(page).getByLabel('API key')).toHaveCount(0);
  // settings: the effort inputs start empty (pass-through), the three fixed model rows carry their expanders
  await expect(dlg(page).getByLabel('medium sends')).toHaveValue('');
  await expect(pane.locator('.lg-limit')).toHaveCount(3);
  const sonnet = pane.locator('.lg-limit', { hasText: 'sonnet' });
  await expect(sonnet.getByLabel('Context window of sonnet, tokens')).toHaveValue('');
  await sonnet.getByRole('button', { name: 'Context limits of sonnet' }).click();
  await expect(sonnet.locator('.cf-rx')).toBeVisible();
  await expect(sonnet.locator('.cf-pct').first().locator('.cf-live')).toHaveText('= 50% of the window the session reports'); // the inherited default
  // one-changed state: sonnet gets a window and a soft percent, the live line recounts in tokens
  await sonnet.getByLabel('Context window of sonnet, tokens').fill('200000');
  await sonnet.getByLabel('Soft limit').fill('40');
  await expect(sonnet.locator('.cf-pct').first().locator('.cf-live')).toHaveText('= 80000 tokens of 200000');
  await expect(sonnet.getByRole('button', { name: '40%', exact: true })).toHaveClass(/on/);
  await dlg(page).getByLabel('medium sends').fill('high');
  // dirty: a row switch asks in the shared #choice overlay, KEEP EDITING stays
  await dlg(page).locator('.cd-row', { hasText: 'Beside gateway' }).click();
  await expect(page.locator('#choice')).toContainText('Unsaved changes:');
  await page.locator('#choice').getByRole('button', { name: 'KEEP EDITING' }).click();
  await expect(pane.locator('.lg-limit')).toHaveCount(3); // still the login pane
  // save: only the Settings block persists, into the login record
  await dlg(page).getByRole('button', { name: 'SAVE', exact: true }).click();
  await expect(dlg(page).locator('.cf-result')).toHaveText('Saved');
  const api = await (await page.request.get('/api/connections')).json();
  expect(api.login).toEqual({ effortMap: { medium: 'high' }, models: [{ id: 'sonnet', contextWindow: 200000, reset: { softPercent: 40 } }] });
  expect(api.connections.length).toBe(1); // the record never became a stored connection
  expect(api.connections[0].id).toBe('e2e-lg');
  // read back: the pane holds the saved values, haiku and opus stay at the inherited default
  await expect(sonnet.getByLabel('Context window of sonnet, tokens')).toHaveValue('200000');
  await expect(sonnet.getByLabel('Soft limit')).toHaveValue('40');
  await expect(dlg(page).getByLabel('medium sends')).toHaveValue('high');
  await expect(pane.locator('.lg-limit', { hasText: 'haiku' }).getByLabel('Context window of haiku, tokens')).toHaveValue('');
  // cancel closes the clean pane without the ask
  await dlg(page).getByRole('button', { name: 'CANCEL' }).click();
  await expect(pane.locator('.cf-result')).toHaveCount(0);
});

test('harness is read-only text "Claude Code" with the "only one for now" note, not a one-choice select', async ({ page }) => {
  writeConnections([]);
  await openDlg(page);
  await dlg(page).locator('.cd-add').click();
  const d = dlg(page).locator('#connDetail');
  // the four named sections of the Squads General pattern (Q24 B)
  for (const t of ['Identity', 'Endpoint', 'Models', 'Effort map']) await expect(d.locator('.se-sec-t', { hasText: t })).toBeVisible();
  await expect(d.locator('.cf-ro')).toHaveText('Claude Code');
  await expect(d.locator('.cf-ro-note')).toHaveText('only one for now');
  await expect(d.locator('select')).toHaveCount(0); // no select anywhere in the form
  // the reserved dirty-dot slot of the Settings restyle must not leak into these labels: the label
  // text starts at its box's left edge, no 7px + 7px slot in front of it
  const lbl = d.locator('.se-row .se-l').first();
  const txtX = await lbl.evaluate((e) => { const r = document.createRange(); r.selectNodeContents(e); return r.getBoundingClientRect().x; });
  expect(txtX - (await lbl.boundingBox())!.x).toBeLessThan(2);
});

test('a stored connection opens in the form; rich list row, the labeled Context limits expander with percent inputs, chips and the live token count', async ({ page }) => {
  writeConnections([{ id: 'e2e-dlg', name: 'Dialog gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: MODELS, effortMap: { low: 'low', medium: 'high', high: 'max' } }]);
  await openDlg(page);
  const row = dlg(page).locator('.cd-row', { hasText: 'Dialog gateway' });
  await expect(row).toContainText('2 models, Claude Code');
  await row.click();
  // the form is open: ADD is disabled with the tooltip here too, not only from its own click
  await expect(dlg(page).locator('.cd-add')).toBeDisabled();
  await expect(dlg(page).locator('.cd-add')).toHaveAttribute('title', 'Save or cancel the open form first.');
  await expect(dlg(page).locator('.dlg-sub')).toHaveText('Edit connection');
  // the subtitle sits under the title, not inline next to it (mockup F2)
  expect((await dlg(page).locator('.dlg-sub').boundingBox())!.y).toBeGreaterThan((await dlg(page).locator('.dlg-title').boundingBox())!.y);
  // TEST CONNECTION sits in the Endpoint section, under the Base URL and API key rows (Q24 B)
  const d = dlg(page).locator('#connDetail');
  const tb = await dlg(page).getByRole('button', { name: 'TEST CONNECTION' }).boundingBox();
  const kb = await dlg(page).getByLabel('API key').boundingBox();
  expect(tb!.y).toBeGreaterThan(kb!.y + kb!.height);
  // the unit-suffixed column headers of the models table (Q24 B), with the Label column after the id
  for (const c of ['Model id', 'Label', 'Vision', 'Context', 'In $/M', 'Out $/M', 'Cache $/M']) await expect(d.locator('.cf-cols .cf-l', { hasText: c })).toBeVisible();
  // a header never wraps onto a second line, however narrow the table gets
  for (const hd of await d.locator('.cf-cols .cf-l').all()) expect((await hd.boundingBox())!.height).toBeLessThanOrEqual(20);
  // the live caption of the Models section names the count
  await expect(d.locator('.se-sec-c', { hasText: 'Ids this connection serves' })).toHaveText('Ids this connection serves. 2 models. An empty Label shows the id.');
  await expect(dlg(page).getByLabel('Name')).toHaveValue('Dialog gateway');
  await expect(dlg(page).getByLabel('API key')).toHaveAttribute('placeholder', 'stored, leave empty to keep');
  // the vision control is a small 18 px checkbox (mockup F1), cyan when checked, not the 34 px input fill
  const visOff = dlg(page).locator('.cf-model').nth(0).getByLabel('Vision');
  const visOn = dlg(page).locator('.cf-model').nth(1).getByLabel('Vision');
  for (const v of [visOff, visOn]) {
    await expect(v).toHaveCSS('width', '18px');
    await expect(v).toHaveCSS('height', '18px');
  }
  await expect(visOn).toBeChecked();
  await expect(visOn).toHaveCSS('background-color', 'rgb(79, 216, 255)');
  await expect(visOff).toHaveCSS('background-color', 'rgb(10, 17, 24)');
  const model = dlg(page).locator('.cf-model').first();
  // the labeled expander with the effect caption (Q24 B): what the percents do, not "reset N percent"
  const xp = model.getByRole('button', { name: /Context limits/ });
  await expect(xp).toContainText('summarises at 50%, drops at 75% of context');
  await expect(model.locator('.cf-rx')).toBeHidden();
  await expect(xp).toHaveAttribute('aria-expanded', 'false');
  await xp.click();
  await expect(model.locator('.cf-rx')).toBeVisible();
  await expect(xp).toHaveAttribute('aria-expanded', 'true');
  await expect(model.getByLabel('Soft limit', { exact: true })).toHaveValue('50');
  await expect(model.getByLabel('Hard limit', { exact: true })).toHaveValue('75');
  // the percent values are mono numbers with the numeric fields' 8 px side padding (mockup F1)
  await expect(model.getByLabel('Soft limit', { exact: true })).toHaveCSS('font-family', '"JetBrains Mono", monospace');
  await expect(model.getByLabel('Soft limit', { exact: true })).toHaveCSS('padding-right', '8px');
  // the model id and the numeric grid fields are mono 13 px too (mockup F1), beating the form's UI font
  await expect(model.getByLabel('Model id')).toHaveCSS('font-family', '"JetBrains Mono", monospace');
  await expect(model.getByLabel('Context window, tokens')).toHaveCSS('font-family', '"JetBrains Mono", monospace');
  await expect(model.getByLabel('Context window, tokens')).toHaveCSS('font-size', '13px');
  // an id wider than its column ellipsises, and the full value rides the title tooltip
  await expect(model.getByLabel('Model id')).toHaveAttribute('title', 'qwen3-max');
  // the numeric columns ellipsise the same way, so they carry their whole value in the title tooltip too
  await expect(model.getByLabel('Context window, tokens')).toHaveAttribute('title', '200000');
  await expect(model.getByLabel('Model id')).toHaveCSS('text-overflow', 'ellipsis');
  const softRow = model.locator('.cf-pct').first();
  const hardRow = model.locator('.cf-pct').nth(1);
  await expect(softRow.locator('.cf-live')).toHaveText('= 100000 tokens of 200000');
  await expect(hardRow.locator('.cf-live')).toHaveText('= 150000 tokens of 200000');
  // both captions sit on their own row, unwrapped right of the chips (mockup F1): their tops stay inside
  // their row's box instead of wrapping below the chips
  for (const pct of [softRow, hardRow]) {
    const rb = await pct.boundingBox();
    const lb = await pct.locator('.cf-live').boundingBox();
    expect(lb!.y).toBeGreaterThanOrEqual(rb!.y);
    expect(lb!.y).toBeLessThan(rb!.y + rb!.height);
  }
  // the preset chips: 30/40/50/60 and 50/60/75/90, the current value lit
  for (const [pct, chips, lit] of [[softRow, ['30%', '40%', '50%', '60%'], '50%'], [hardRow, ['50%', '60%', '75%', '90%'], '75%']] as const) {
    for (const c of chips) await expect(pct.getByRole('button', { name: c, exact: true })).toBeVisible();
    await expect(pct.getByRole('button', { name: lit, exact: true })).toHaveClass(/on/);
    // the chips travel as one group: either all sit on the row or the whole group wraps, never one chip alone
    const ys = await pct.locator('.cf-chip').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().y)));
    expect(Math.max(...ys) - Math.min(...ys)).toBe(0);
  }
  await expect(model.locator('.cf-rxnote')).toHaveText('Share of the 200000 token window. Soft: context is summarised. Hard: context is dropped.');
  await model.getByLabel('Soft limit', { exact: true }).fill('60');
  await expect(softRow.locator('.cf-live')).toHaveText('= 120000 tokens of 200000');
  await expect(xp).toContainText('summarises at 60%, drops at 75% of context'); // the caption follows the edit
  // the effortMap rows are always visible with the stored values, plus the example line (Q24 B)
  await expect(dlg(page).getByLabel('medium sends')).toHaveValue('high');
  await expect(d.locator('.cf-ex')).toContainText("An empty field passes the effort word unchanged.");
});

// The per-model display label: the Label column of the models table edits it, SAVE persists it into
// connections.json, and every surface that showed the model id (the agent card metadata, the node
// status line) shows the label instead, with the raw id still reachable in the tooltips.
test('a per-model display label: edited in the models table, saved to the file, shown on the agent card and the node line', async ({ page }) => {
  const file = writeConnections([{ id: 'e2e-lab', name: 'Label gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: [{ id: 'nvidia/qwen3-235b-a22b-nvfp4', capabilities: { vision: false } }], effortMap: {} }]);
  await openDlg(page);
  await dlg(page).locator('.cd-row', { hasText: 'Label gateway' }).click();
  // untouched default: empty value, the id as its ghost text, the tooltip naming the default
  const lab = dlg(page).locator('.cf-model').first().getByLabel('Display label');
  await expect(lab).toHaveValue('');
  await expect(lab).toHaveAttribute('placeholder', 'nvidia/qwen3-235b-a22b-nvfp4');
  await expect(lab).toHaveAttribute('title', 'Empty shows the model id (nvidia/qwen3-235b-a22b-nvfp4).');
  await lab.fill('Qwen3 Max');
  await dlg(page).getByRole('button', { name: 'SAVE', exact: true }).click();
  await expect(dlg(page).locator('.cf-result')).toHaveText('Saved');
  // persisted into connections.json (the file the server rereads at every call), exactly as saved
  expect(JSON.parse(readFileSync(file, 'utf8')).connections[0].models[0]).toMatchObject({ id: 'nvidia/qwen3-235b-a22b-nvfp4', label: 'Qwen3 Max' });
  await page.keyboard.press('Escape'); // the clean form closes without the ask
  // a squad on this connection, a workspace on the squad: the arbiter card shows the label, not the id
  const squad = (await (await post(page, '/api/squads/create', {
    name: 'Label squad', arbiter: { connection: 'e2e-lab', model: 'nvidia/qwen3-235b-a22b-nvfp4', effort: 'medium' },
    roles: [{ id: 'searcher', description: 'Lookups.', connection: 'e2e-lab', model: 'nvidia/qwen3-235b-a22b-nvfp4' }],
  })).json()) as any;
  const wsName = uniq('labws'), ws = await createWs(page, wsName, { squadId: squad.id });
  try {
    await open(page, wsName);
    // the arbiter card: the metadata shows the label, the raw id stays in the header tooltip
    await expect(page.locator('#pmeta')).toContainText('Qwen3 Max');
    await expect(page.locator('#pmeta')).not.toContainText('nvidia/qwen3-235b-a22b-nvfp4');
    expect(await page.locator('#ptitle').getAttribute('title')).toContain('nvidia/qwen3-235b-a22b-nvfp4');
    // a spawned agent on the role: the node status line shows the label, the raw id line rides the node tooltip
    await say(page, ws, 'tool mcp__jarvis__spawn_agent {"name":"helper","task":"say done","role":"searcher"}');
    const node = page.locator('#nodes .node', { hasText: 'helper' });
    await expect(node.locator('.sub')).toHaveText(/^idle · Qwen3 Max( ·|$)/); // the label, never the id
    await expect(node.locator('title')).toHaveText(/^idle · nvidia\/qwen3-235b-a22b-nvfp4( ·|$)/); // the id rides the node tooltip
    // a live session reports a suffixed runtime id (claude-opus-5-5[1m], ARCHITECTURE.md) with no exact
    // entry: the card still shows the label, and the raw runtime id stays in the header tooltip. The fake
    // reports the model on the turn's init line, so the rmodel turn arms it and the next turn lands it
    const agentId = events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'helper').agent.id;
    const results = () => events(ws).filter((e) => e.type === 'result' && e.agentId === agentId).length;
    await post(page, '/api/send', { ws, id: agentId, text: 'rmodel nvidia/qwen3-235b-a22b-nvfp4[1m]\nsay hi' });
    await expect.poll(results).toBe(2); // the spawn's own turn is the first
    await post(page, '/api/send', { ws, id: agentId, text: 'say hi again' });
    await expect.poll(results).toBe(3);
    await node.press('Enter'); // the helper's card
    await expect(page.locator('#ptitle')).toHaveText('HELPER');
    await expect(page.locator('#pmeta')).toContainText('Qwen3 Max');
    await expect(page.locator('#pmeta')).not.toContainText('NVFP4');
    await expect.poll(async () => await page.locator('#ptitle').getAttribute('title')).toContain('nvidia/qwen3-235b-a22b-nvfp4[1m]'); // the turn lands the new runtime id
  } finally {
    await post(page, '/api/workspaces/archive', { ws });
    await post(page, '/api/squads/delete', { id: squad.id });
    writeConnections([{ id: 'e2e-dlg', name: 'Dialog gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: MODELS, effortMap: { low: 'low', medium: 'high', high: 'max' } }]); // the serial tests after this one pick up where the models-table test left off
  }
});

test('deleting a model row is an inline confirm, not a stacked modal', async ({ page }) => {
  await openDlg(page);
  await dlg(page).locator('.cd-row', { hasText: 'Dialog gateway' }).click();
  const model = dlg(page).locator('.cf-model').first();
  await model.getByRole('button', { name: 'Remove model' }).click();
  // the confirm fills the row: red tint, the question and KEEP + REMOVE on one line (mockup F2)
  await expect(model).toContainText('Remove qwen3-max from this connection?');
  const confirm = model.locator('.cf-confirm');
  await expect(confirm.getByRole('button', { name: 'KEEP' })).toBeVisible();
  const rm = confirm.getByRole('button', { name: 'REMOVE' });
  await expect(rm).toBeVisible();
  await expect(model).toHaveCSS('border-color', 'rgb(242, 120, 120)');
  await expect(model).toHaveCSS('background-color', 'rgba(255, 107, 107, 0.07)');
  await expect(rm).toHaveCSS('background-color', 'rgb(242, 120, 120)'); // REMOVE is filled red
  await confirm.getByRole('button', { name: 'KEEP' }).click();
  await expect(model).toContainText('summarises at 50%, drops at 75% of context');
  await model.getByRole('button', { name: 'Remove model' }).click();
  await model.getByRole('button', { name: 'REMOVE' }).click(); // the confirm's REMOVE
  await expect(dlg(page).locator('.cf-model')).toHaveCount(1);
  await expect(dlg(page).locator('.cf-model').first().getByLabel('Model id')).toHaveValue('vision-model');
  // ADD MODEL sits under the rows and appends an empty row to the form
  await dlg(page).getByRole('button', { name: 'ADD MODEL' }).click();
  await expect(dlg(page).locator('.cf-model')).toHaveCount(2);
  await expect(dlg(page).locator('.cf-model').last().getByLabel('Model id')).toHaveValue('');
});

test('TEST CONNECTION runs every model; the answer sits inline next to the button, results per row, cache fields only in the tooltip over the cache-read cell', async ({ page }) => {
  const gw = await gateway();
  try {
    await openDlg(page);
    await dlg(page).locator('.cd-row', { hasText: 'Dialog gateway' }).click();
    await dlg(page).getByLabel('Base URL').fill(gw.url);
    await dlg(page).getByLabel('API key').fill(KEY);
    await dlg(page).getByRole('button', { name: 'TEST CONNECTION' }).click();
    await expect(dlg(page).locator('.cf-tres')).toHaveText('OK: 2 models'); // the green inline answer (Q24 B)
    await expect(dlg(page).locator('.cf-tres')).toHaveClass(/good/);
    await expect(dlg(page).locator('.cf-tested')).toHaveText(/^Tested .+, 2 of 2 ok$/);
    const results = dlg(page).locator('.cf-mres');
    await expect(results).toHaveCount(2);
    await expect(results.first()).toHaveText('ok'); // the gateway answers with the asked model id: no suffix
    // the painted tooltip opens over the cache-read cell and carries the outcome line, the caption and
    // the cache fields with separators (mockup F1-tooltip); the native title is gone
    const cache = dlg(page).getByLabel('Cache read price, USD per million tokens');
    const tipOf = async (i: number) => {
      await cache.nth(i).hover();
      const tip = dlg(page).locator('.cf-tip.open');
      await expect(tip).toBeVisible();
      return tip;
    };
    // the section form is tall: park the scroll so the first row sits high enough that the card has
    // room below it (the flip-above fallback belongs to the last-row test below)
    await dlg(page).locator('#connDetail').evaluate((e) => { e.scrollTop += 160; });
    const tip = await tipOf(0);
    // the card opens BELOW the hovered row, over the rows after it, never over the Models header (mockup F1-tooltip)
    const row0 = await dlg(page).locator('.cf-model').nth(0).boundingBox();
    const tipBox = await tip.boundingBox();
    expect(tipBox!.y).toBeGreaterThan(row0!.y + row0!.height);
    await expect(results.first()).not.toHaveAttribute('title');
    await expect(tip.locator('b').first()).toHaveText('qwen3-max: ok');
    await expect(tip.locator('i')).toHaveText('Usage reported by the gateway');
    await expect(tip.locator('.cf-tln')).toHaveCount(2);
    await expect(tip.locator('.cf-tln').nth(0)).toContainText('cache_creation_input_tokens');
    await expect(tip.locator('.cf-tln b').nth(0)).toHaveText('5');
    await expect(tip.locator('.cf-tln').nth(1)).toContainText('cache_read_input_tokens');
    await expect(tip.locator('.cf-tln b').nth(1)).toHaveText('2');
    // hovering the result line opens the same card, not only the cache-read cell (mockup F1-tooltip);
    // the listeners live on the row, so leaving the result text for the blank part keeps the card open
    await results.first().hover();
    await expect(tip).toBeVisible();
    await expect(tip.locator('b').first()).toHaveText('qwen3-max: ok');
    await results.first().dispatchEvent('pointerleave', { bubbles: false });
    await expect(tip).toBeVisible();
    const tip2 = await tipOf(1);
    await expect(tip2.locator('b').first()).toHaveText('vision-model: ok');
    await expect(tip2.locator('.cf-tln b').nth(1)).toHaveText('2');
    expect(gw.hits.map((h) => h.model).sort()).toEqual(['qwen3-max', 'vision-model']);
    expect(gw.hits.every((h) => h.auth === `Bearer ${KEY}`)).toBe(true);
    // a wrong key fails inline with the gateway's status, not in the result line alone
    await dlg(page).getByLabel('API key').fill('wrong-key-value-123456');
    await dlg(page).getByRole('button', { name: 'TEST CONNECTION' }).click();
    await expect(dlg(page).locator('.cf-tres')).toHaveText('0 of 2 ok');
    await expect(dlg(page).locator('.cf-tres')).toHaveClass(/part/);
    await expect(dlg(page).locator('.cf-tested')).toHaveText(/0 of 2 ok$/);
    await expect(results.first()).toContainText('failed: HTTP 401');
    const tip3 = await tipOf(0);
    await expect(tip3.locator('b').first()).toHaveText('qwen3-max: failed: HTTP 401 invalid key');
    await expect(tip3.locator('i')).toHaveText('Usage reported by the gateway');
    await expect(tip3.locator('.cf-tln')).toHaveCount(0); // no cache fields on a failed probe
  } finally { gw.close(); }
});

// The hover that opens the tooltip auto-scrolls its row to the bottom edge of the scrolling form; with
// no room left below, the card flips above the row instead of being clipped by the form's bottom.
test('the tooltip flips above the row when the hovered row sits at the bottom of the form', async ({ page }) => {
  const many = Array.from({ length: 10 }, (_, i) => ({ id: `m-${i}`, capabilities: { vision: false } }));
  writeConnections([{ id: 'e2e-flip', name: 'Flip gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: many, effortMap: {} }]);
  const gw = await gateway();
  try {
    await openDlg(page);
    await dlg(page).locator('.cd-row', { hasText: 'Flip gateway' }).click();
    await dlg(page).getByLabel('Base URL').fill(gw.url);
    await dlg(page).getByLabel('API key').fill(KEY);
    await dlg(page).getByRole('button', { name: 'TEST CONNECTION' }).click();
    await expect(dlg(page).locator('.cf-mres.good')).toHaveCount(10);
    const last = dlg(page).locator('.cf-model').last();
    // park the form so the last row's bottom sits just inside the visible bottom edge: no room for the
    // card below the row, like a hover on a row the user scrolled to the bottom; a hover() here would
    // auto-scroll the row back to the middle, so the pointer event is dispatched without scrolling
    await dlg(page).locator('#connDetail').evaluate((e) => {
      const row = e.querySelector('.cf-model:last-child');
      e.scrollTop += row!.getBoundingClientRect().bottom - e.getBoundingClientRect().bottom + 2;
    });
    await last.getByLabel('Cache read price, USD per million tokens').dispatchEvent('pointerenter');
    const tip = dlg(page).locator('.cf-tip.open');
    await expect(tip).toBeVisible();
    const t = await tip.boundingBox();
    const r = await last.boundingBox();
    expect(t!.y + t!.height).toBeLessThanOrEqual(r!.y + 1); // flipped above, not clipped below
  } finally { gw.close(); }
});

// A long Base URL shows both its ends through the middle-truncated stand-in, the full value sits in
// the tooltip, and a click hands the real input back (Q24 B).
test('a long Base URL is middle-truncated with the full value in the tooltip; a click edits it', async ({ page }) => {
  const long = 'https://kotlin-self-hosted-inference-poc.develop.example.internal-litellm-gateway.example.com/v1';
  writeConnections([{ id: 'e2e-long', name: 'Long URL gateway', baseUrl: long, apiKey: KEY, harness: 'claude-code', models: MODELS, effortMap: {} }]);
  await openDlg(page);
  await dlg(page).locator('.cd-row', { hasText: 'Long URL gateway' }).click();
  const d = dlg(page).locator('#connDetail');
  const snap = d.locator('.cf-urlsnap');
  await expect(snap).toBeVisible();
  await expect(snap).toHaveText(/https:\/\/kotlin-self-hosted.+….+\/v1/); // both ends of the host stay readable
  await expect(snap).toHaveAttribute('title', long); // the tooltip carries the whole URL
  await expect(d.getByLabel('Base URL')).toHaveValue(long); // the input under it keeps the real value
  await snap.click();
  await expect(d.getByLabel('Base URL')).toBeFocused(); // the click hands the real input back
  await expect(snap).toBeHidden();
  await d.getByLabel('Name').click(); // blur: the stand-in returns
  await expect(snap).toBeVisible();
});

test('closing the dialog with unsaved edits asks in the footer; DISCARD closes, KEEP EDITING stays', async ({ page }) => {
  writeConnections([{ id: 'e2e-dlg', name: 'Dialog gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: MODELS, effortMap: {} }]);
  await openDlg(page);
  await dlg(page).locator('.cd-row', { hasText: 'Dialog gateway' }).click();
  await dlg(page).getByLabel('Name').fill('Renamed but unsaved');
  await page.keyboard.press('Escape');
  const foot = dlg(page).locator('.dlg-foot');
  await expect(foot).toContainText('Unsaved changes:'); // the footer question, no stacked #choice overlay
  await expect(page.locator('#choice')).not.toBeVisible();
  // DISCARD is a red outline button, not red text on a dark fill (mockup F2)
  const discard = foot.getByRole('button', { name: 'DISCARD' });
  await expect(discard).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(discard).toHaveCSS('border-color', 'rgba(242, 120, 120, 0.6)');
  await foot.getByRole('button', { name: 'KEEP EDITING' }).click();
  await expect(dlg(page).getByRole('button', { name: 'CANCEL' })).toBeVisible(); // the form footer is back
  await expect(dlg(page)).toBeVisible();
  await expect(dlg(page).getByLabel('Name')).toHaveValue('Renamed but unsaved');
  await dlg(page).getByRole('button', { name: 'Close' }).click(); // the close X asks the same way
  await expect(foot).toContainText('Unsaved changes:');
  await foot.getByRole('button', { name: 'DISCARD' }).click();
  await expect(dlg(page)).not.toBeVisible();
  // nothing was saved: the server still has the old name
  const api = await (await page.request.get('/api/connections')).json();
  expect(api.connections.find((c: any) => c.id === 'e2e-dlg')?.name).toBe('Dialog gateway');
});

test('a clean form closes without the ask, and the close X works', async ({ page }) => {
  await openDlg(page);
  await dlg(page).locator('.cd-row', { hasText: 'Dialog gateway' }).click();
  await dlg(page).getByRole('button', { name: 'Close' }).click();
  await expect(page.locator('#choice')).not.toBeVisible();
  await expect(dlg(page)).not.toBeVisible();
});

test('SAVE stores the form, DELETE CONNECTION removes the connection after its confirm', async ({ page }) => {
  const gw = await gateway();
  try {
    await openDlg(page);
    await dlg(page).locator('.cd-row', { hasText: 'Dialog gateway' }).click();
    await dlg(page).getByLabel('Base URL').fill(gw.url);
    await dlg(page).getByLabel('Name').fill('Saved from dialog');
    await dlg(page).getByRole('button', { name: 'SAVE', exact: true }).click();
    await expect(dlg(page).locator('.cf-result')).toHaveText('Saved');
    await expect(dlg(page).locator('.cd-row', { hasText: 'Saved from dialog' })).toBeVisible();
    const api = await (await page.request.get('/api/connections')).json();
    expect(api.connections.find((c: any) => c.name === 'Saved from dialog')?.baseUrl).toBe(gw.url);
    expect(JSON.stringify(api)).not.toContain(KEY);
    // the rename is saved, the key never reaches a response
    await dlg(page).locator('.cd-row', { hasText: 'Saved from dialog' }).click();
    await dlg(page).getByRole('button', { name: 'DELETE CONNECTION' }).click();
    await page.locator('#choice').getByRole('button', { name: 'DELETE' }).click(); // the confirm
    await expect(dlg(page).locator('.cd-row', { hasText: 'Saved from dialog' })).toHaveCount(0);
  } finally { gw.close(); }
});

// The delete guard of a connection a squad depends on (mockup F10): the refusal names the squad and its
// roles as bullets in the result line of the form, not in a stacked modal; once the squad is switched off
// the connection, the delete succeeds.
test('DELETE CONNECTION is refused while a squad role names the connection; after the squad moves off it succeeds', async ({ page }) => {
  writeConnections([{ id: 'e2e-dlg', name: 'Dialog gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: MODELS }]);
  const squad = (await (await post(page, '/api/squads/create', { name: 'Guard squad', roles: [{ id: 'searcher', description: 'Mechanical lookups.', connection: 'e2e-dlg', model: 'qwen3-max' }] })).json()) as any;
  try {
    await openDlg(page);
    await expect(dlg(page).locator('.cd-row', { hasText: 'Dialog gateway' }).locator('.cd-used')).toHaveText('Used by Guard squad');
    await dlg(page).locator('.cd-row', { hasText: 'Dialog gateway' }).click();
    const line = dlg(page).locator('.cf-result');
    await dlg(page).getByRole('button', { name: 'DELETE CONNECTION' }).click();
    await page.locator('#choice').getByRole('button', { name: 'DELETE' }).click(); // the confirm
    await expect(dlg(page)).toBeVisible(); // refused: the guard message stays in the form
    await expect(line).toHaveClass(/bad/);
    await expect(line).toContainText('1 squad uses this connection:');
    await expect(line).toContainText('- Guard squad: role searcher');
    await expect(line).toContainText('Point them to another connection first.');
    // the squad is switched off the connection, so the delete goes through
    await post(page, '/api/squads/update', { id: squad.id, name: 'Guard squad', roles: [{ id: 'searcher', description: 'Mechanical lookups.', model: 'haiku' }] });
    await dlg(page).getByRole('button', { name: 'DELETE CONNECTION' }).click();
    await page.locator('#choice').getByRole('button', { name: 'DELETE' }).click();
    await expect(dlg(page).locator('.cd-row', { hasText: 'Dialog gateway' })).toHaveCount(0);
  } finally { await post(page, '/api/squads/delete', { id: squad.id }); }
});

// The health dot of a list row reports that row own connection (gray = nothing ran through it yet, green
// = a positive outcome, yellow or red = a failed one). A green Anthropic login must not paint every
// other row green: each row reads the outcome of its own connection key.
test('the row dot reports the row own connection, never the login outcome', async ({ page }) => {
  writeConnections([{ id: 'ui-gw', name: 'Silent gateway', baseUrl: 'http://127.0.0.1:9', apiKey: 'sk-ui-gw-0123456789', harness: 'claude-code', models: [{ id: 'qwen3-max', capabilities: {} }] }]);
  const squad = (await (await post(page, '/api/squads/create', { name: 'Dot squad', roles: [{ id: 'searcher', description: 'Mechanical lookups.', connection: 'ui-gw', model: 'qwen3-max' }] })).json()) as any;
  let loginWs = '', gwWs = '';
  try {
    loginWs = await createWs(page, uniq('dotlogin'));
    gwWs = await createWs(page, uniq('dotgw'), { squadId: squad.id });
    // one explicit probe through the login (a workspace on the default squad) turns only the login row green
    await post(page, '/api/connections/probe', { ws: loginWs });
    await openDlg(page);
    const rows = dlg(page).locator('.cd-row');
    await expect(rows.filter({ hasText: 'Anthropic login' }).locator('.hdot')).toHaveClass('hdot ok');
    await expect(rows.filter({ hasText: 'Silent gateway' }).locator('.hdot')).toHaveClass(/^hdot\s*$/); // gray: nothing ran through the gateway
    // a probe through the squad searcher lands on the gateway key, and only its row turns green; the rows paint on open, so reopen
    await post(page, '/api/connections/probe', { ws: gwWs });
    await openDlg(page);
    await expect(rows.filter({ hasText: 'Silent gateway' }).locator('.hdot')).toHaveClass('hdot ok');
    await expect(rows.filter({ hasText: 'Anthropic login' }).locator('.hdot')).toHaveClass('hdot ok');
  } finally {
    for (const w of [loginWs, gwWs]) if (w) await post(page, '/api/workspaces/archive', { ws: w });
    await post(page, '/api/squads/delete', { id: squad.id });
    writeConnections([]);
  }
});
