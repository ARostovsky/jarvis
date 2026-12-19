import { createServer, type Server } from 'node:http';
import { test, expect, post, uniq, writeConnections, createWs, type Page } from '../helpers.ts';

// The rebuilt Connections dialog (plan 3.12, mockup F1): master-detail with rich list rows, the
// two-column form, one-line model rows with the chevron-expanded reset panel (percent inputs, preset
// chips, live token counts), the TEST CONNECTION button in the Models header with the "Tested ..., N of M
// ok" line, per-model inline results with the cache fields in the row tooltip, the disabled ADD while a
// form is open, and the dirty-close ask. The spec replaces the whole connections file, so its tests run
// one after another, never in parallel.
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

test('harness stubs render disabled inside the "only Claude Code" label; only Claude Code is selectable', async ({ page }) => {
  writeConnections([]);
  await openDlg(page);
  await dlg(page).locator('.cd-add').click();
  const harness = dlg(page).getByLabel('Harness (only Claude Code for now)');
  await expect(harness).toHaveValue('claude-code');
  for (const o of await harness.locator('option').all()) {
    const label = (await o.textContent()) ?? '';
    // the attribute is what a browser honors on <option>: toBeDisabled misreads it here
    if (label === 'Claude Code') await expect(o).not.toHaveAttribute('disabled');
    else { await expect(o).toHaveAttribute('disabled', ''); await expect(label).toMatch(/\(TBD\)$/); }
  }
  await expect(harness.locator('option', { hasText: 'Pi' })).toHaveAttribute('disabled', '');
});

test('a stored connection opens in the form; rich list row, the collapsed reset summary, the chevron with percent inputs, chips and the live token count', async ({ page }) => {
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
  // TEST CONNECTION ends flush with the right edge the Base URL field and the model cards share, not
  // 6 px short of it (dialog.css gives every dialog button a right margin; this dialog opts out)
  const tb = await dlg(page).getByRole('button', { name: 'TEST CONNECTION' }).boundingBox();
  const ub = await dlg(page).getByLabel('Base URL').boundingBox();
  expect(Math.abs((tb!.x + tb!.width) - (ub!.x + ub!.width))).toBeLessThan(0.5);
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
  await expect(model.locator('.cf-msum')).toHaveText('reset 50 / 75 percent');
  await expect(model.locator('.cf-rx')).toBeHidden();
  const chev = model.getByRole('button', { name: 'Reset limits' });
  await expect(chev).toHaveAttribute('aria-expanded', 'false');
  await chev.click();
  await expect(model.locator('.cf-rx')).toBeVisible();
  await expect(chev).toHaveAttribute('aria-expanded', 'true');
  await expect(model.getByLabel('Soft limit', { exact: true })).toHaveValue('50');
  await expect(model.getByLabel('Hard limit', { exact: true })).toHaveValue('75');
  // the percent values are mono numbers with the numeric fields' 8 px side padding (mockup F1)
  await expect(model.getByLabel('Soft limit', { exact: true })).toHaveCSS('font-family', '"JetBrains Mono", monospace');
  await expect(model.getByLabel('Soft limit', { exact: true })).toHaveCSS('padding-right', '8px');
  // the model id and the numeric grid fields are mono 13 px too (mockup F1), beating the form's UI font
  await expect(model.getByLabel('Model id')).toHaveCSS('font-family', '"JetBrains Mono", monospace');
  await expect(model.getByLabel('Context window, tokens')).toHaveCSS('font-family', '"JetBrains Mono", monospace');
  await expect(model.getByLabel('Context window, tokens')).toHaveCSS('font-size', '13px');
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
  }
  await expect(model.locator('.cf-rxnote')).toHaveText('Share of the 200000 token window. Soft: context is summarised. Hard: context is dropped.');
  await model.getByLabel('Soft limit', { exact: true }).fill('60');
  await expect(softRow.locator('.cf-live')).toHaveText('= 120000 tokens of 200000');
  await expect(model.locator('.cf-msum')).toHaveText('reset 60 / 75 percent');
  // the effortMap row is always visible, with the stored values
  await expect(dlg(page).getByLabel('medium sends')).toHaveValue('high');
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
  await expect(model).toContainText('reset 50 / 75 percent');
  await model.getByRole('button', { name: 'Remove model' }).click();
  await model.getByRole('button', { name: 'REMOVE' }).click(); // the confirm's REMOVE
  await expect(dlg(page).locator('.cf-model')).toHaveCount(1);
  await expect(dlg(page).locator('.cf-model').first().getByLabel('Model id')).toHaveValue('vision-model');
  // ADD MODEL sits under the rows and appends an empty row to the form
  await dlg(page).getByRole('button', { name: 'ADD MODEL' }).click();
  await expect(dlg(page).locator('.cf-model')).toHaveCount(2);
  await expect(dlg(page).locator('.cf-model').last().getByLabel('Model id')).toHaveValue('');
});

test('TEST CONNECTION runs every model; the Tested line sits in the Models header, results inline, cache fields only in the tooltip over the cache-read cell', async ({ page }) => {
  const gw = await gateway();
  try {
    await openDlg(page);
    await dlg(page).locator('.cd-row', { hasText: 'Dialog gateway' }).click();
    await dlg(page).getByLabel('Base URL').fill(gw.url);
    await dlg(page).getByLabel('API key').fill(KEY);
    await dlg(page).getByRole('button', { name: 'TEST CONNECTION' }).click();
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
