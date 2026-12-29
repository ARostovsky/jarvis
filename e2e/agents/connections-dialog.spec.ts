import { createServer, type Server } from 'node:http';
import { readFileSync } from 'node:fs';
import { test, expect, post, uniq, writeConnections, createWs, say, open, events, type Page } from '../helpers.ts';

// The rebuilt Connections dialog (plan 3.12, mockup F1, the Q24-B Squads General sections): master-detail
// with rich list rows and the dot legend, four named form sections (Identity, Endpoint, Models, Effort
// map), one-line model rows with the labeled Context limits expander (percent inputs, preset chips, live
// token counts), TEST CONNECTION beside the Base URL and API key with the inline answer, the middle-
// truncated Base URL, read-only harness text, per-model inline results with the cache fields in the row
// tooltip, the always-active ADD (its click asks before discarding a dirty form), and the dirty-close
// ask. The login pane is the same
// form wholesale (Q2 C): read-only Identity without the Models row (the list row counts them, Q4 A), a
// read-only endpoint block with a disabled TEST CONNECTION, the shared models table with the capability
// chips (Q1 A), and Settings with the effort map. The spec replaces the whole connections file, so its
// tests run one after another, never in parallel.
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
  { id: 'qwen3-max', capabilities: { vision: false, websearch: false }, contextWindow: 200000, reset: { softPercent: 50, hardPercent: 75 }, pricing: { inputUsdPerMtok: 0.5, outputUsdPerMtok: 2 } },
  { id: 'vision-model', capabilities: { vision: true, websearch: false } },
];
// The login record the server's boot seed writes (the same shape here, so the pane and the list row
// count models from the data, Q4 A); the context windows only keep the entries whole for the current server.
const LOGIN = {
  effortMap: {},
  models: [
    { id: 'haiku', contextWindow: 180000, capabilities: { vision: true, websearch: true } },
    { id: 'sonnet', contextWindow: 180000, capabilities: { vision: true, websearch: true } },
    { id: 'opus', contextWindow: 180000, capabilities: { vision: true, websearch: true } },
  ],
};

const dlg = (page: Page) => page.locator('#connections');
const openDlg = async (page: Page) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Connections…' }).click();
  await expect(dlg(page)).toBeVisible();
};

test.afterAll(() => { writeConnections([]); }); // leave nothing for the specs after this one on the same server

test('the built-in login row and the empty state; ADD CONNECTION stays active with a form open, a dirty form asks first', async ({ page }) => {
  writeConnections([], { login: LOGIN });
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
  // the user bug fix: ADD stays active also while a form is open, with no tooltip naming a way out
  await expect(add).toBeEnabled();
  await expect(add).not.toHaveAttribute('title');
  await dlg(page).getByLabel('Name').fill('Half written');
  // a dirty form asks before ADD discards it; KEEP EDITING keeps the edits in place
  await add.click();
  await expect(page.locator('#choice')).toContainText('Unsaved changes:');
  await page.locator('#choice').getByRole('button', { name: 'KEEP EDITING' }).click();
  await expect(dlg(page).getByLabel('Name')).toHaveValue('Half written');
  await add.click();
  await page.locator('#choice').getByRole('button', { name: 'DISCARD' }).click();
  await expect(dlg(page).locator('.dlg-sub')).toHaveText('New connection');
  await expect(dlg(page).getByLabel('Name')).toHaveValue('');
  await expect(dlg(page).getByLabel('Base URL')).toHaveValue('');
  // no models, nothing to test: the button is hidden until a model row exists (mockup F10 card 6)
  await expect(dlg(page).getByRole('button', { name: 'TEST CONNECTION' })).toBeHidden();
  await dlg(page).getByRole('button', { name: 'ADD MODEL' }).click();
  await expect(dlg(page).getByRole('button', { name: 'TEST CONNECTION' })).toBeVisible();
});

// The left list order: the built-in Anthropic login pins first, the stored connections follow
// alphabetically by name, whatever order the file keeps them in.
test('the list pins the Anthropic login first and sorts the connections alphabetically', async ({ page }) => {
  const conn = (id: string, name: string) => ({ id, name, baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: [MODELS[0]], effortMap: {} });
  writeConnections([conn('e2e-z', 'Zeta gateway'), conn('e2e-a', 'Alpha gateway'), conn('e2e-b', 'Beta gateway')]);
  await openDlg(page);
  await expect(dlg(page).locator('#connList .cd-row .cd-name')).toHaveText(['Anthropic login', 'Alpha gateway', 'Beta gateway', 'Zeta gateway']);
});

// The Anthropic login pane (Q2 C): full stored-form parity. Identity keeps its read-only rows minus the
// Models row (Q4 A), the endpoint block is read-only facts with a TEST CONNECTION drawn disabled plus
// its one-line hint, the models table is the stored form's own (capability chips, ADD MODEL, the
// inline-confirm REMOVE), and Settings keeps the effort map. SAVE posts the full model entries into the
// login record, which is never a stored connection; a REMOVE the server refuses (the referrer guard)
// lands in the result line.
test('the Anthropic login row opens its pane: stored-form parity, editable models, save roundtrip', async ({ page }) => {
  writeConnections([{ id: 'e2e-lg', name: 'Beside gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: MODELS, effortMap: {} }], { login: LOGIN });
  await openDlg(page);
  await dlg(page).locator('.cd-row.login').click();
  // the pane title row: the login's own dot (the '' key, whatever the shared server last saw through it) and the Built in chip
  await expect(dlg(page).locator('.dlg-sub')).toHaveText('Anthropic login');
  await expect(dlg(page).locator('.lg-name')).toHaveText('Anthropic login');
  await expect(dlg(page).locator('.lg-head .hdot')).toHaveClass(/^hdot( ok| minor| major)?$/);
  await expect(dlg(page).locator('.lg-head .chip')).toHaveText('Built in');
  const pane = dlg(page).locator('#connDetail');
  // identity: the read-only fact rows, the Models row gone (Q4 A: the list row counts them), no form field
  for (const t of ['Your own Claude CLI login; not a stored connection', 'your Claude CLI login (the CLI keeps the token)', 'Claude Code', 'every squad that picks no connection'])
    await expect(pane).toContainText(t);
  await expect(pane.locator('.se-l', { hasText: 'Models' })).toHaveCount(0);
  await expect(dlg(page).getByLabel('Name')).toHaveCount(0);
  await expect(dlg(page).getByLabel('Base URL')).toHaveCount(0);
  await expect(dlg(page).getByLabel('API key')).toHaveCount(0);
  // the endpoint block: read-only facts, TEST CONNECTION drawn disabled with the one-line hint, never hidden
  await expect(pane).toContainText('none: your own Claude CLI login');
  await expect(pane).toContainText('kept by the Claude CLI login');
  const test = dlg(page).getByRole('button', { name: 'TEST CONNECTION' });
  await expect(test).toBeVisible();
  await expect(test).toBeDisabled();
  // clean on open: SAVE is ghost+disabled until the first edit (the connstyle rule)
  const saveBtn = dlg(page).getByRole('button', { name: 'SAVE', exact: true });
  await expect(saveBtn).toBeDisabled();
  await expect(pane.locator('.cf-tres')).toHaveText('No endpoint to test: the login runs when a session does.');
  // the shared models table: the live caption counts from the record, the rows carry their chips lit
  await expect(pane.locator('.se-sec-c', { hasText: 'Ids the Anthropic login serves' })).toHaveText('Ids the Anthropic login serves. 3 models. An empty Label shows the id.');
  await expect(pane.locator('.cf-model')).toHaveCount(3);
  const haiku = pane.locator('.cf-model').nth(0); // the record's order: haiku, sonnet, opus
  const sonnet = pane.locator('.cf-model').nth(1);
  await expect(sonnet.getByLabel('Model id')).toHaveValue('sonnet');
  await expect(sonnet.getByLabel('Context window, tokens')).toHaveValue('180000');
  const chips = sonnet.locator('.cf-caps .cf-chip');
  await expect(chips).toHaveCount(3);
  await expect(chips.nth(0)).toHaveText('vision');
  await expect(chips.nth(1)).toHaveText('web');
  await expect(chips.nth(0)).toHaveClass(/on/); // lit = on
  await expect(chips.nth(1)).toHaveClass(/on/);
  await expect(chips.nth(2)).toHaveText('think'); // the thinking switch, positive capability semantics: lit = thinking on
  await expect(chips.nth(2)).toHaveClass(/on/); // lit = the default: no thinking flag stored
  await expect(chips.nth(2)).toHaveAttribute('aria-pressed', 'true');
  await expect(chips.nth(2)).toHaveAttribute('title', 'thinking: this model reasons before answering; off sends thinking disabled to the gateway');
  // the capabilities line is the card's second line: a Capabilities caption starts at the grid start,
  // the three chips follow it on one y, below the fields grid, left-aligned (not right-aligned)
  const capLine = sonnet.locator('.cf-caps');
  await expect(capLine.locator('.cf-l')).toHaveText('Capabilities:');
  const capBox = await capLine.locator('.cf-l').boundingBox();
  const chipBoxes = await sonnet.locator('.cf-caps .cf-chip').evaluateAll((els) => els.map((e) => { const b = e.getBoundingClientRect(); return { h: b.height, y: Math.round(b.y), x: Math.round(b.x) }; }));
  const grid = await sonnet.locator('.cf-grid').boundingBox();
  expect(Math.abs(capBox!.x - grid!.x)).toBeLessThanOrEqual(1); // the caption starts level with the fields grid, subpixel slack
  expect(chipBoxes[0].y).toBeLessThan(capBox!.y + capBox!.height); // the chips ride the caption's line, vertically centered on it
  expect(chipBoxes[0].y + chipBoxes[0].h).toBeGreaterThan(capBox!.y);
  expect(chipBoxes[0].y).toBe(chipBoxes[1].y);
  expect(chipBoxes[1].y).toBe(chipBoxes[2].y);
  expect(chipBoxes[0].x).toBeGreaterThan(capBox!.x + capBox!.width);
  expect(chipBoxes[2].y).toBeGreaterThanOrEqual(grid!.y + grid!.height);
  // ADD MODEL appends an empty row; REMOVE is the inline confirm of the shared table (a redraw closes
  // every expander, so this runs before the one-changed edits below)
  await dlg(page).getByRole('button', { name: 'ADD MODEL' }).click();
  await expect(pane.locator('.cf-model')).toHaveCount(4);
  await expect(pane.locator('.cf-model').last().getByLabel('Model id')).toHaveValue('');
  await pane.locator('.cf-model').last().getByRole('button', { name: 'Remove model' }).click();
  await expect(pane.locator('.cf-confirm')).toContainText('Remove this model from the Anthropic login?');
  await pane.locator('.cf-confirm').getByRole('button', { name: 'REMOVE' }).click(); // the confirm's REMOVE drops the row
  await expect(pane.locator('.cf-model')).toHaveCount(3);
  await sonnet.getByRole('button', { name: 'Context limits' }).click();
  await expect(sonnet.locator('.cf-rx')).toBeVisible();
  await expect(sonnet.locator('.cf-pct').first().locator('.cf-live')).toHaveText('= 90000 tokens of 180000'); // the inherited 50 / 75 defaults
  // an inherited percent still reads on its row: the empty field ghosts the default and its preset chip
  // stays lit, so the percent number and the selected button match the live line (the same row once read
  // as "no number, nothing selected" while the tokens counted at 75)
  const softIn = sonnet.getByLabel('Soft limit', { exact: true }), hardIn = sonnet.getByLabel('Hard limit', { exact: true });
  await expect(softIn).toHaveValue('');
  await expect(softIn).toHaveAttribute('placeholder', '50');
  await expect(sonnet.locator('.cf-pct').first().getByRole('button', { name: '50%', exact: true })).toHaveClass(/on/);
  await expect(hardIn).toHaveValue('');
  await expect(hardIn).toHaveAttribute('placeholder', '75');
  await expect(sonnet.locator('.cf-pct').nth(1).getByRole('button', { name: '75%', exact: true })).toHaveClass(/on/);
  await sonnet.locator('.cf-pct').nth(1).getByRole('button', { name: '75%', exact: true }).click(); // the lit default chip is a no-op: the field keeps its inherited empty
  await expect(hardIn).toHaveValue('');
  // the one-changed state: sonnet gets a window and a soft percent (the live line recounts in tokens),
  // the haiku web chip flips off, so the save carries capabilities too
  await sonnet.getByLabel('Context window, tokens').fill('200000');
  await sonnet.getByLabel('Soft limit', { exact: true }).fill('40');
  await expect(sonnet.locator('.cf-pct').first().locator('.cf-live')).toHaveText('= 80000 tokens of 200000');
  await expect(sonnet.getByRole('button', { name: '40%', exact: true })).toHaveClass(/on/);
  const haikuWeb = haiku.locator('.cf-caps .cf-chip').nth(1);
  await haikuWeb.click();
  await expect(haikuWeb).not.toHaveClass(/on/);
  await expect(haikuWeb).toHaveAttribute('aria-pressed', 'false');
  // the sonnet think chip flips off, so the save carries thinking:false into the login record
  const sonnetThink = sonnet.locator('.cf-caps .cf-chip').nth(2);
  await sonnetThink.click();
  await expect(sonnetThink).not.toHaveClass(/on/);
  await expect(sonnetThink).toHaveAttribute('aria-pressed', 'false');
  await dlg(page).getByLabel('medium sends').fill('high');
  await expect(saveBtn).toBeEnabled(); // the first edit lights it
  // dirty: a row switch asks in the shared #choice overlay, KEEP EDITING stays
  await dlg(page).locator('.cd-row', { hasText: 'Beside gateway' }).click();
  await expect(page.locator('#choice')).toContainText('Unsaved changes:');
  await page.locator('#choice').getByRole('button', { name: 'KEEP EDITING' }).click();
  await expect(pane.locator('.cf-model')).toHaveCount(3); // still the login pane
  // save: the full model entries persist into the login record (capabilities on every entry, the
  // server materializes them), never a stored connection
  await dlg(page).getByRole('button', { name: 'SAVE', exact: true }).click();
  await expect(dlg(page).locator('.cf-result')).toHaveText('Saved');
  // read back: the pane holds the saved values
  await expect(sonnet.getByLabel('Context window, tokens')).toHaveValue('200000');
  await expect(sonnet.getByLabel('Soft limit', { exact: true })).toHaveValue('40');
  await expect(sonnet.locator('.cf-caps .cf-chip').nth(2)).not.toHaveClass(/on/); // thinking:false persisted with the record: the chip reads dim
  await expect(dlg(page).getByLabel('medium sends')).toHaveValue('high');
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
  // the user bug fix: a selected connection never disables ADD; its click moves the clean form to the
  // new-connection form, and the row click moves back without an ask (nothing was dirty)
  await expect(dlg(page).locator('.cd-add')).toBeEnabled();
  await dlg(page).locator('.cd-add').click();
  await expect(dlg(page).locator('.dlg-sub')).toHaveText('New connection');
  await expect(dlg(page).getByLabel('Name')).toHaveValue('');
  await row.click();
  await expect(page.locator('#choice')).not.toBeVisible();
  await expect(dlg(page).locator('.dlg-sub')).toHaveText('Edit connection');
  // the subtitle sits under the title, not inline next to it (mockup F2)
  expect((await dlg(page).locator('.dlg-sub').boundingBox())!.y).toBeGreaterThan((await dlg(page).locator('.dlg-title').boundingBox())!.y);
  // TEST CONNECTION sits in the Endpoint section, under the Base URL and API key rows (Q24 B)
  const d = dlg(page).locator('#connDetail');
  const tb = await dlg(page).getByRole('button', { name: 'TEST CONNECTION' }).boundingBox();
  const kb = await dlg(page).getByLabel('API key').boundingBox();
  expect(tb!.y).toBeGreaterThan(kb!.y + kb!.height);
  // the unit-suffixed column headers of the models table (Q24 B), with the Label column after the id
  for (const c of ['Model id', 'Label', 'Context', 'In $/M', 'Out $/M', 'Cache $/M']) await expect(d.locator('.cf-cols .cf-l', { hasText: c })).toBeVisible();
  await expect(d.locator('.cf-cols .cf-l', { hasText: 'Capabilities' })).toHaveCount(0); // the header row drops it: the capabilities line carries its own caption
  // a header never wraps onto a second line, however narrow the table gets
  for (const hd of await d.locator('.cf-cols .cf-l').all()) expect((await hd.boundingBox())!.height).toBeLessThanOrEqual(20);
  // the live caption of the Models section names the count
  await expect(d.locator('.se-sec-c', { hasText: 'Ids this connection serves' })).toHaveText('Ids this connection serves. 2 models. An empty Label shows the id.');
  await expect(dlg(page).getByLabel('Name')).toHaveValue('Dialog gateway');
  await expect(dlg(page).getByLabel('API key')).toHaveAttribute('placeholder', 'stored, leave empty to keep');
  // the capability control (Q1 A): fixed mini chips per row, "vision" and "web", lit = on, dim = off,
  // one click toggles, the tooltip names the capability in full; the third chip is the thinking switch,
  // "think", same positive semantics: lit = thinking on (the default), dim = thinking disabled
  const rowChips = (row: number) => dlg(page).locator('.cf-model').nth(row).locator('.cf-caps .cf-chip');
  await expect(rowChips(0)).toHaveCount(3);
  await expect(rowChips(0).nth(0)).toHaveText('vision');
  await expect(rowChips(0).nth(1)).toHaveText('web');
  await expect(rowChips(0).nth(2)).toHaveText('think');
  await expect(rowChips(0).nth(2)).toHaveClass(/on/); // lit: no thinking flag stored, the model's default
  await expect(rowChips(0).nth(0)).not.toHaveClass(/on/); // qwen3-max: vision off, dim
  await expect(rowChips(0).nth(1)).not.toHaveClass(/on/); // web off, dim
  await expect(rowChips(1).nth(0)).toHaveClass(/on/); // vision-model: vision on, lit
  await expect(rowChips(1).nth(0)).toHaveAttribute('title', 'vision: this model reads screenshots and photos');
  await expect(rowChips(1).nth(1)).toHaveAttribute('title', 'web: this model may use the WebSearch tool');
  await expect(rowChips(1).nth(1)).toHaveAttribute('aria-pressed', 'false'); // dim until the click below
  await rowChips(1).nth(1).click(); // one click toggles the capability
  await expect(rowChips(1).nth(1)).toHaveClass(/on/);
  await expect(rowChips(1).nth(1)).toHaveAttribute('aria-pressed', 'true');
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

// The honest-pending TEST CONNECTION, the Check now pattern: the click clears the stale per-row
// answers, the Tested line and the slot, and the button goes disabled with aria-busy and its label
// swapped for the one turning glyph while the probe is in flight, a stray second click during the
// flight sends no second probe, and an answer that lands after a row switch is dropped: it must
// never paint another connection's results.
test('TEST CONNECTION pending: a spinner-only disabled button in flight, a stale answer after a row switch is dropped', async ({ page }) => {
  const gw = await gateway();
  try {
    writeConnections([
      { id: 'e2e-pend', name: 'Pending gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: [MODELS[0]], effortMap: {} },
      { id: 'e2e-pend2', name: 'Second gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: MODELS, effortMap: {} },
    ]);
    await openDlg(page);
    await dlg(page).locator('.cd-row', { hasText: 'Pending gateway' }).click();
    await dlg(page).getByLabel('Base URL').fill(gw.url);
    await dlg(page).getByLabel('API key').fill(KEY);
    const test = dlg(page).locator('.se-row .btn'); // the TEST CONNECTION button, stable while its label is the spinning glyph
    const painted = () => dlg(page).locator('.cf-mres.good, .cf-mres.bad'); // only a result paints the class
    await test.click();
    await expect(dlg(page).locator('.cf-tres')).toHaveText('OK: 1 model'); // the green inline answer
    await expect(painted()).toHaveCount(1); // the stale per-row answer sits on its row
    // the second click runs behind a held probe, so the pending state is observable
    let probes = 0, release = () => {};
    await page.route('**/api/connections/probe', async (r) => { probes++; await new Promise<void>((res) => (release = res)); await r.continue(); });
    const seat = Math.round((await test.boundingBox())!.width); // the label-width seat at rest
    await test.click();
    await expect(test).toBeDisabled();
    await expect(test).toHaveAttribute('aria-busy', 'true');
    await expect(test).toHaveText('↻'); // spinner-only pending: no Working or Testing words anywhere
    await expect(test.locator('.spinning')).toHaveCSS('animation-name', 'spin'); // the glyph turns, the Check now pattern
    expect(Math.abs((await test.boundingBox())!.width - seat), 'the spinner rides inside the label-width seat, no glyph-square jump').toBeLessThanOrEqual(1); // a subpixel of label round-up
    await expect(dlg(page).locator('.cf-tres')).toHaveText(''); // the stale OK went with the click, the slot says nothing
    await expect(painted()).toHaveCount(0); // the stale per-row answer cleared too
    await expect(dlg(page).locator('.cf-tested')).toHaveText('');
    await test.dispatchEvent('click'); // a stray second click during the flight: no second probe starts
    await expect.poll(() => probes).toBe(1);
    // the row switches under the probe (the form is dirty: the ask folds away with DISCARD)
    await dlg(page).locator('.cd-row', { hasText: 'Second gateway' }).click();
    await page.locator('#choice').getByRole('button', { name: 'DISCARD' }).click();
    await release(); // the probe answer travels now, into a form it must not paint
    await page.waitForTimeout(400); // enough for the stale answer to arrive and be dropped
    expect(probes).toBe(1); // still one probe: the stray click never sent another
    await expect(dlg(page).locator('.cf-tres')).toHaveText('');
    await expect(painted()).toHaveCount(0); // nothing painted on the second connection
    // back on the first connection: its rows carry no result from the dropped probe either
    await dlg(page).locator('.cd-row', { hasText: 'Pending gateway' }).click();
    await expect(painted()).toHaveCount(0);
    await expect(dlg(page).locator('.cf-tres')).toHaveText('');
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
  await expect(dlg(page).getByRole('button', { name: 'SAVE', exact: true })).toBeDisabled(); // clean: ghost+disabled (connstyle)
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
    let delPosts = 0, release = () => {};
    await page.route('**/api/connections/delete', async (r) => { delPosts++; await new Promise<void>((res) => (release = res)); await r.continue(); });
    const del = dlg(page).getByRole('button', { name: 'DELETE CONNECTION' });
    await del.click();
    await expect(page.locator('#choice')).toBeVisible(); // the confirm is up
    await expect(del).toBeEnabled(); // the confirm runs before the busy state: the button keeps its label while the user deliberates
    await expect(del).toHaveText('DELETE CONNECTION');
    await expect(del).not.toHaveAttribute('aria-busy', 'true');
    await page.locator('#choice').getByRole('button', { name: 'DELETE' }).click(); // the confirm
    const delSeat = dlg(page).locator('.cf-del'); // by class: the label swap renames the role
    await expect(delSeat).toBeDisabled(); // only the actual delete POST takes the spinner seat
    await expect(delSeat).toHaveAttribute('aria-busy', 'true');
    await expect(delSeat).toHaveText('↻');
    await release();
    await expect(dlg(page).locator('.cd-row', { hasText: 'Saved from dialog' })).toHaveCount(0);
    expect(delPosts).toBe(1);
  } finally { gw.close(); }
});

// The Context prompt section (Q28 B, the Squads System-prompt block): after Effort map, before the result
// line. The head-row label names the field ("System prompt"), the caption drops the words the label
// already says, the live counter turns amber from 3600 and red at 4000, SAVE posts the text into the
// squads store with the connection save, Reset empties the field so the key dies at the next save, and
// the Anthropic login pane gets the same section, keyed by the reserved login id.
test('the Context prompt section: Squads block look, counter states, save roundtrip, Reset deletes the key; the login pane gets the same section', async ({ page }) => {
  const conn = { id: 'e2e-ctx', name: 'Prompt gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: MODELS, effortMap: {} };
  writeConnections([conn]);
  // seed the store key through the route the section rides (apiKey empty keeps the stored key)
  expect((await post(page, '/api/connections/update', { ...conn, apiKey: '', contextPrompt: 'Be terse.' })).ok()).toBe(true);
  await openDlg(page);
  await dlg(page).locator('.cd-row', { hasText: 'Prompt gateway' }).click();
  const d = dlg(page).locator('#connDetail');
  const title = d.locator('.se-sec-t', { hasText: 'Context prompt' });
  await expect(title).toBeVisible();
  await expect(d.locator('.se-sec-c', { hasText: 'Extra words appended' })).toHaveText('Extra words appended for every agent on this connection.');
  const eff = d.locator('.se-sec-t', { hasText: 'Effort map' });
  const res = d.locator('.cf-result');
  expect((await title.boundingBox())!.y).toBeGreaterThan((await eff.boundingBox())!.y); // after Effort map
  expect((await res.boundingBox())!.y).toBeGreaterThan((await title.boundingBox())!.y); // before the result line
  await expect(d.locator('.se-phead .se-lm')).toHaveText('System prompt'); // the head-row label, not "Prompt"
  const ta = d.getByLabel('System prompt');
  await expect(ta).toHaveValue('Be terse.'); // prefilled from the squads store
  await expect(ta).toHaveCSS('font-family', 'Rajdhani, sans-serif'); // UI font: prompts are text, not code
  const count = d.locator('.se-count');
  await expect(count).toHaveText('9 / 4000');
  const reset = d.getByRole('button', { name: 'Reset to default' });
  await expect(reset).toBeVisible(); // away from the empty default
  const save = dlg(page).getByRole('button', { name: 'SAVE', exact: true });
  await expect(save).toBeDisabled(); // clean on open: ghost until the first edit
  // the counter states: amber from 3600, red at the 4000 limit
  await ta.fill('y'.repeat(3600));
  await expect(count).toHaveText('3600 / 4000');
  await expect(count).toHaveClass(/warn/);
  await ta.fill('z'.repeat(4000));
  await expect(count).toHaveText('4000 / 4000');
  await expect(count).toHaveClass(/over/);
  await expect(save).toBeEnabled(); // the first edit lights it
  await save.click();
  await expect(res).toHaveText('Saved');
  let store = await (await page.request.get('/api/squads')).json();
  expect(store.contextPrompts['e2e-ctx']).toBe('z'.repeat(4000)); // the save wrote the squads-store key
  // the row re-picked re-reads the store; Reset empties the text and the next save deletes the key
  await dlg(page).locator('.cd-row', { hasText: 'Prompt gateway' }).click();
  await expect(ta).toHaveValue('z'.repeat(4000));
  await reset.click();
  await expect(ta).toHaveValue('');
  await expect(count).toHaveText('0 / 4000');
  await expect(reset).toBeHidden(); // back at the empty default: nothing to reset
  await save.click();
  await expect(res).toHaveText('Saved');
  store = await (await page.request.get('/api/squads')).json();
  expect(store.contextPrompts?.['e2e-ctx']).toBeUndefined(); // the key died at save
  // the login pane gets the same section (stored-form parity): the identical markup, its own caption
  await dlg(page).locator('.cd-row.login').click();
  await expect(d.locator('.se-sec-t', { hasText: 'Context prompt' })).toBeVisible();
  await expect(d.locator('.se-sec-c', { hasText: 'Extra words appended' })).toHaveText('Extra words appended for every agent on the Anthropic login.');
  await expect(d.locator('.se-phead .se-lm')).toHaveText('System prompt'); // the same head-row label
  await expect(d.locator('.se-count')).toHaveText('0 / 4000'); // no key yet: the empty default
  await expect(d.getByRole('button', { name: 'Reset to default' })).toBeHidden();
});

// The login's own Context prompt (the reserved "@login" key of the squads store): the login pane saves
// it with its one SAVE, it persists across a reload, Reset deletes the key at the next save, and the
// login entry is immortal: an API delete of the pseudo-id is a no-op and a stored connection delete
// leaves the login row and its key alone.
test('the login Context prompt: save roundtrip under the reserved id, persists across a reload, Reset deletes the key; the login entry is immortal', async ({ page }) => {
  writeConnections([], { login: LOGIN });
  await openDlg(page);
  await dlg(page).locator('.cd-row.login').click();
  const d = dlg(page).locator('#connDetail');
  await expect(dlg(page).getByRole('button', { name: 'DELETE CONNECTION' })).toHaveCount(0); // the login pane offers no delete
  const ta = d.getByLabel('System prompt');
  const save = dlg(page).getByRole('button', { name: 'SAVE', exact: true });
  await expect(save).toBeDisabled(); // clean on open
  await ta.fill('Login words.');
  await expect(d.locator('.se-count')).toHaveText('12 / 4000');
  await save.click();
  await expect(d.locator('.cf-result')).toHaveText('Saved');
  let store = await (await page.request.get('/api/squads')).json();
  expect(store.contextPrompts?.['@login']).toBe('Login words.'); // the reserved id, not a connection id
  // persists across a reload: the pane re-reads the squads store key
  await page.reload();
  await openDlg(page);
  await dlg(page).locator('.cd-row.login').click();
  await expect(d.getByLabel('System prompt')).toHaveValue('Login words.');
  await expect(save).toBeDisabled(); // clean again: the saved text is the baseline
  // the login entry survives operations that delete connections
  expect((await post(page, '/api/connections/create', { name: 'Doomed gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: MODELS })).ok()).toBe(true);
  const doomed = (await (await page.request.get('/api/connections')).json()).connections.find((c: any) => c.name === 'Doomed gateway').id;
  expect((await post(page, '/api/connections/delete', { id: doomed })).ok()).toBe(true);
  expect((await post(page, '/api/connections/delete', { id: '@login' })).status()).toBe(204); // the pseudo-id: a silent no-op
  await openDlg(page);
  await dlg(page).locator('.cd-row.login').click();
  await expect(d.getByLabel('System prompt')).toHaveValue('Login words.'); // the key survived both deletes
  await expect(dlg(page).locator('.cd-row.login')).toBeVisible();
  // Reset empties the field and the next save deletes the key, like any connection's
  await d.getByRole('button', { name: 'Reset to default' }).click();
  await expect(d.getByLabel('System prompt')).toHaveValue('');
  await save.click();
  await expect(d.locator('.cf-result')).toHaveText('Saved');
  store = await (await page.request.get('/api/squads')).json();
  expect(store.contextPrompts?.['@login']).toBeUndefined(); // the key died at save
});

// A new connection: the empty textarea is fine, the prompt is written under the id the create returned,
// and deleting the connection drops its key (the delete cleanup that keeps the next boot valid).
test('a new connection carries its prompt from the create; the delete drops the key', async ({ page }) => {
  writeConnections([]);
  await openDlg(page);
  await dlg(page).locator('.cd-add').click();
  const d = dlg(page).locator('#connDetail');
  await expect(d.getByLabel('System prompt')).toHaveValue(''); // the new-connection pane starts empty
  await dlg(page).getByLabel('Name').fill('Born with a prompt');
  await dlg(page).getByLabel('Base URL').fill('https://born.example.com');
  await dlg(page).getByLabel('API key').fill(KEY);
  await dlg(page).getByRole('button', { name: 'ADD MODEL' }).click(); // the schema demands at least one model entry
  await d.locator('.cf-model').last().getByLabel('Model id').fill('qwen3-max');
  await d.getByLabel('System prompt').fill('Fresh words.');
  await dlg(page).getByRole('button', { name: 'SAVE', exact: true }).click();
  await expect(d.locator('.cf-result')).toHaveText('Saved');
  const api = await (await page.request.get('/api/connections')).json();
  const id = api.connections.find((c: any) => c.name === 'Born with a prompt').id;
  const store = await (await page.request.get('/api/squads')).json();
  expect(store.contextPrompts[id]).toBe('Fresh words.'); // under the id the create just made
  await dlg(page).getByRole('button', { name: 'DELETE CONNECTION' }).click();
  await page.locator('#choice').getByRole('button', { name: 'DELETE' }).click(); // the confirm
  await expect(dlg(page).locator('.cd-row', { hasText: 'Born with a prompt' })).toHaveCount(0);
  const after = await (await page.request.get('/api/squads')).json();
  expect(after.contextPrompts?.[id]).toBeUndefined(); // the key died with the connection
  writeConnections([]); // leave nothing for the specs after this one on the same server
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

// A percent chip that already equals its field is a no-op (the user-reported no-op dirty): the click
// neither changes the value nor dirties the form, so SAVE stays ghost+disabled and the X closes
// without the ask.
test('a percent chip that already equals its field is a no-op, not a dirtying edit', async ({ page }) => {
  writeConnections([{ id: 'e2e-chip', name: 'Chip gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: MODELS, effortMap: {} }]);
  await openDlg(page);
  await dlg(page).locator('.cd-row', { hasText: 'Chip gateway' }).click();
  const row = dlg(page).locator('.cf-model').first();
  await row.getByRole('button', { name: 'Context limits' }).click();
  await expect(row.locator('.cf-rx')).toBeVisible();
  const softPct = row.locator('.cf-pct').first();
  const soft = softPct.getByLabel('Soft limit', { exact: true });
  await expect(soft).toHaveValue('50'); // the record's softPercent: the 50% chip is the lit preset
  const save = dlg(page).getByRole('button', { name: 'SAVE', exact: true });
  await expect(save).toBeDisabled(); // clean form
  await softPct.getByRole('button', { name: '50%', exact: true }).click(); // the no-op click
  await expect(soft).toHaveValue('50');
  await expect(save).toBeDisabled(); // still clean: the chip did not dirty the form
  await dlg(page).locator('.dlg-x').click();
  await expect(dlg(page)).not.toBeVisible(); // no ask on close: the form was never dirty
});

// The login save through the server's record: the exact echo carries the full entries with their
// capabilities (the server materializes the block on read, the valueless filter is gone: an id-only
// row stores), and a REMOVE of a model a squad still names is refused with the referrer guard's
// bullets in the result line. Both halves need the stage A server; this test sits last so its
// failure never skips the dialog tests above it.
test('the login save persists full entries; the referrer guard refuses a REMOVE a squad names', async ({ page }) => {
  writeConnections([{ id: 'e2e-lg', name: 'Beside gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: MODELS, effortMap: {} }], { login: LOGIN });
  await openDlg(page);
  await dlg(page).locator('.cd-row.login').click();
  const pane = dlg(page).locator('#connDetail');
  const sonnet = pane.locator('.cf-model').nth(1); // the record's order: haiku, sonnet, opus
  await sonnet.getByLabel('Context window, tokens').fill('200000');
  await pane.locator('.cf-model').nth(0).locator('.cf-caps .cf-chip').nth(1).click(); // haiku web off: the save carries capabilities
  await dlg(page).getByLabel('medium sends').fill('high');
  await dlg(page).getByRole('button', { name: 'SAVE', exact: true }).click();
  await expect(dlg(page).locator('.cf-result')).toHaveText('Saved');
  const api = await (await page.request.get('/api/connections')).json();
  expect(api.login).toEqual({ effortMap: { medium: 'high' }, models: [
    { id: 'haiku', capabilities: { vision: true, websearch: false }, contextWindow: 180000 },
    { id: 'sonnet', capabilities: { vision: true, websearch: true }, contextWindow: 200000 },
    { id: 'opus', capabilities: { vision: true, websearch: true }, contextWindow: 180000 },
  ] });
  expect(api.connections.length).toBe(1); // the record never became a stored connection
  expect(api.connections[0].id).toBe('e2e-lg');
  // the referrer guard: a REMOVE of a model a squad names is refused with its bullets in the result line
  const squad = (await (await post(page, '/api/squads/create', { name: uniq('lgguard'), roles: [{ id: 'searcher', description: 'Mechanical lookups.', model: 'sonnet' }] })).json()) as any;
  try {
    await dlg(page).locator('.cd-row.login').click();
    await pane.locator('.cf-model').nth(1).getByRole('button', { name: 'Remove model' }).click();
    await pane.locator('.cf-confirm').getByRole('button', { name: 'REMOVE' }).click();
    await dlg(page).getByRole('button', { name: 'SAVE', exact: true }).click();
    await expect(dlg(page).locator('.cf-result')).toHaveClass(/bad/);
    // the shared server also runs the example squad, which names sonnet: the count is not ours to assert
    await expect(dlg(page).locator('.cf-result')).toContainText(/uses? model "sonnet" of the Anthropic login:/);
    await expect(dlg(page).locator('.cf-result')).toContainText(': role searcher');
    await expect(dlg(page).locator('.cf-result')).toContainText('Point them to another model first.');
  } finally { await post(page, '/api/squads/delete', { id: squad.id }); }
});

// The login model swap of the same pane: a model id edited in place while a squad names it warns
// first in the shared #choice overlay (the affected squads, roles and logists, and what happens to the
// running sessions), CANCEL keeps everything, and SAVE AND RESTART rewrites the squad's references to the
// new id and keeps it in the catalog. The squad names its own model, so the shared server's example squad
// stays out of the affected list and untouched.
test('the login save warns before a model swap: the affected squads, then SAVE AND RESTART rewrites them', async ({ page }) => {
  writeConnections([], { login: { effortMap: {}, models: [...LOGIN.models, { id: 'swapper', capabilities: { vision: true, websearch: true } }] } });
  const squadName = uniq('lgswap');
  const squad = (await (await post(page, '/api/squads/create', { name: squadName, roles: [{ id: 'searcher', description: 'Mechanical lookups.', model: 'swapper' }] })).json()) as any;
  try {
    await openDlg(page);
    await dlg(page).locator('.cd-row.login').click();
    const pane = dlg(page).locator('#connDetail');
    await expect(pane.locator('.cf-model')).toHaveCount(4); // the record's order: haiku, sonnet, opus, swapper
    await pane.locator('.cf-model').nth(3).getByLabel('Model id').fill('swapper-2');
    await dlg(page).getByRole('button', { name: 'SAVE', exact: true }).click();
    // the confirm: the affected list and the running-session sentence in the shared overlay
    await expect(page.locator('#choice')).toBeVisible();
    await expect(page.locator('#choiceTitle')).toHaveText('SWITCH MODEL');
    await expect(page.locator('#choiceText')).toContainText('1 squad uses model "swapper" of the Anthropic login:');
    await expect(page.locator('#choiceText')).toContainText(`- ${squadName}: role searcher`);
    await expect(page.locator('#choiceText')).toContainText('Renamed to "swapper-2".');
    await expect(page.locator('#choiceQuestion')).toContainText('starts a fresh session on the new model');
    // CANCEL keeps the catalog and the squad as they were
    await page.locator('#choice').getByRole('button', { name: 'CANCEL' }).click();
    await expect(page.locator('#choice')).not.toBeVisible();
    let api = await (await page.request.get('/api/connections')).json();
    expect(api.login.models.map((m: any) => m.id)).toEqual(['haiku', 'sonnet', 'opus', 'swapper']);
    // the pane is still dirty with the edit: SAVE again, confirm this time
    await dlg(page).getByRole('button', { name: 'SAVE', exact: true }).click();
    await expect(page.locator('#choice')).toBeVisible();
    await page.locator('#choice').getByRole('button', { name: 'SAVE AND RESTART' }).click();
    await expect(dlg(page).locator('.cf-result')).toHaveText('Saved');
    api = await (await page.request.get('/api/connections')).json();
    expect(api.login.models.map((m: any) => m.id)).toEqual(['haiku', 'sonnet', 'opus', 'swapper-2']);
    const store = await (await page.request.get('/api/squads')).json();
    expect(store.squads.find((q: any) => q.id === squad.id).roles[0].model).toBe('swapper-2');
  } finally { await post(page, '/api/squads/delete', { id: squad.id }); }
});

