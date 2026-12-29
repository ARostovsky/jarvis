// Screenshots of the Connections dialog (docs/screenshots/*.png) for the docs. Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4741 npm run shots:connections
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, post, writeConnections, type Page } from '../../e2e/helpers.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4741 npm run shots:connections');

// The seeded registry: a synthetic default desk, never a copy of anyone's live connections.json (the
// file src/agents/connections-config.ts reads). One stored connection in the shape of a plain Anthropic
// API login - a generic name, the two current Claude flagships with their plain labels and their real
// 1000K default windows (the SDK shifts nothing), placeholder key so no secret reaches the png - plus a
// local Ollama entry (localhost url, its 'ollama' key). No squad runs on either on this server, so every
// row says so - the desk keeps to the plain login. The picked row is the Anthropic connection: its record
// carries a window, reset percents, prices and a non-default effortMap, so the form shows what a row
// carries.
const ANTHROPIC = {
  id: 'c-anthropic',
  name: 'Anthropic API',
  baseUrl: 'https://api.anthropic.com',
  apiKey: 'sk-ant-shots-0123456789abcdef',
  harness: 'claude-code',
  models: [
    { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', capabilities: { vision: true, websearch: true }, contextWindow: 1000000, reset: { softPercent: 50, hardPercent: 75 }, pricing: { inputUsdPerMtok: 3, outputUsdPerMtok: 15, cacheReadUsdPerMtok: 0.3 } },
    { id: 'claude-opus-5-6', label: 'Opus 5.6', capabilities: { vision: true, websearch: true }, contextWindow: 1000000, pricing: { inputUsdPerMtok: 5, outputUsdPerMtok: 25, cacheReadUsdPerMtok: 0.5 } },
  ],
  effortMap: { low: 'low', medium: 'high', high: 'max' },
};
const OLLAMA = {
  id: 'c-ollama',
  name: 'Ollama local',
  baseUrl: 'http://localhost:11434',
  apiKey: 'ollama',
  harness: 'claude-code',
  models: [
    { id: 'gemma4:e4b-it-qat', label: 'Gemma 4 E4B', capabilities: { vision: true, websearch: false }, contextWindow: 128000, thinking: false, reset: { softPercent: 75, hardPercent: 90 } },
  ],
  effortMap: {},
};
const CONNECTIONS = [ANTHROPIC, OLLAMA];

const dlg = (page: Page) => page.locator('#connections');
// The dialog's 820 px height cap scrolls the form inside #connDetail and a taller viewport alone cannot lift
// it (the cap wins over 92 vh), so every shot stretches the dialog to its content before it fires.
const stretch = async (page: Page) => {
  await dlg(page).evaluate((el) => { el.style.height = 'fit-content'; el.style.maxHeight = 'none'; });
  const whole = await dlg(page).evaluate((el) => {
    const d = el.querySelector('#connDetail');
    return d!.scrollHeight <= d!.clientHeight + 1; // the pane no longer scrolls: nothing is cut at the bottom
  });
  expect(whole).toBe(true);
};
// Nothing may run past the right edge: the pane fits the dialog width (finding C1); vertical scroll is fine.
const fits = async (page: Page) => {
  expect(await dlg(page).evaluate((el) => [el, ...el.querySelectorAll('#connDetail, .cf-models')].every((n) => n.scrollWidth <= n.clientWidth + 1))).toBe(true);
};

// The docs image of a stored connection: the dialog open from the Settings gear menu, the gateway picked in
// the master-detail form, the first model row's Context limits expander open with the percent inputs and the
// live token count, the Context prompt section (Q28 B) under the Effort map.
const PROMPT = 'Prefer short answers. Name the file you touch.';
test('connections dialog @docs', async ({ page }) => {
  mkdirSync(dir!, { recursive: true });
  writeConnections(CONNECTIONS);
  // the seeded context prompt (the squads store): the section shows a real text and its live counter
  expect((await post(page, '/api/connections/update', { ...ANTHROPIC, apiKey: '', contextPrompt: PROMPT })).ok()).toBe(true);
  await page.setViewportSize({ width: 1400, height: 1300 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Connections…' }).click();
  // the dialog opened with the built-in login row and the two seeded connections; the list reads
  // alphabetically (the way the product sorts it), the registry keeps its own order
  await expect(dlg(page)).toBeVisible();
  await expect(dlg(page).locator('.cd-row.login .cd-name')).toHaveText('Anthropic login');
  await expect(dlg(page).locator('.cd-row:not(.login) .cd-name')).toHaveText(['Anthropic API', 'Ollama local']);
  const row = dlg(page).locator('.cd-row:has(.cd-name:text-is("Anthropic API"))');
  await expect(row).toContainText('2 models, Claude Code');
  await expect(row).toContainText('Not used by any squad'); // no squad runs on the Anthropic connection on this server: the desk keeps to the plain login
  await row.click();
  // the form of the picked connection: the four sections, the read-only harness, the one TEST CONNECTION button
  await expect(dlg(page).getByLabel('Name')).toHaveValue('Anthropic API');
  await expect(dlg(page).locator('.cf-model')).toHaveCount(2);
  // the Label column: every row carries its display label, the way a kept record reads
  await expect(dlg(page).locator('.cf-model').first().getByLabel('Display label')).toHaveValue('Sonnet 5.6');
  await expect(dlg(page).locator('.cf-model').nth(1).getByLabel('Display label')).toHaveValue('Opus 5.6');
  for (const t of ['Identity', 'Endpoint', 'Models', 'Effort map', 'Context prompt']) await expect(dlg(page).locator('.se-sec-t', { hasText: t })).toBeVisible();
  // the Context prompt section: the Squads System-prompt block, prefilled from the store with its counter
  await expect(dlg(page).locator('.se-phead .se-lm')).toHaveText('System prompt');
  await expect(dlg(page).getByLabel('System prompt')).toHaveValue(PROMPT);
  await expect(dlg(page).locator('#connDetail .se-count')).toHaveText(`${PROMPT.length} / 4000`);
  await expect(dlg(page).locator('#connDetail .cf-ro').first()).toHaveText('Claude Code');
  await expect(dlg(page).getByRole('button', { name: 'TEST CONNECTION' })).toHaveCount(1);
  // a selected connection never disables ADD: the strip stays active next to the open form
  await expect(dlg(page).locator('.cd-add')).toBeEnabled();
  await expect(dlg(page).locator('.dlg-foot')).toContainText('DELETE CONNECTION');
  await expect(dlg(page).locator('.dlg-foot')).toContainText('SAVE');
  // the opened Context limits expander of the first model: the record sets a window and percents, so the
  // inputs carry them and the live line recounts the soft share in tokens
  const model = dlg(page).locator('.cf-model').first();
  await model.getByRole('button', { name: 'Context limits' }).click();
  await expect(model.locator('.cf-rx')).toBeVisible();
  await expect(model.getByLabel('Context window, tokens')).toHaveValue('1000000'); // the real 1000K default window
  await expect(model.getByLabel('Soft limit')).toHaveValue('50');
  await expect(model.getByLabel('Hard limit')).toHaveValue('75');
  await expect(model.locator('.cf-pct').first().locator('.cf-live')).toHaveText('= 500000 tokens of 1000000');
  await expect(model.locator('.cf-pct').nth(1).locator('.cf-live')).toHaveText('= 750000 tokens of 1000000');
  // the explicit percents read selected: their own chips stay lit next to the numbers
  await expect(model.locator('.cf-pct').first().getByRole('button', { name: '50%', exact: true })).toHaveClass(/on/);
  await expect(model.locator('.cf-pct').nth(1).getByRole('button', { name: '75%', exact: true })).toHaveClass(/on/);
  await expect(dlg(page).getByLabel('medium sends')).toHaveValue('high');
  await fits(page);
  await stretch(page);
  await expect(dlg(page).getByRole('button', { name: 'ADD MODEL' })).toBeVisible(); // the png must carry the whole form
  await dlg(page).screenshot({ path: join(dir!, 'connections-dialog.png') });
  // the row hover: the login row takes the one --cyan-a08 wash of every row list, perceivable over
  // the list's own --raised fill where the old same-colour hover was invisible
  const loginRow = dlg(page).locator('.cd-row.login');
  await loginRow.hover();
  {
    const wash = await page.evaluate(() => {
      const d = document.createElement('div');
      d.style.backgroundColor = 'var(--cyan-a08)';
      document.body.append(d);
      const c = getComputedStyle(d).backgroundColor;
      d.remove();
      return c;
    });
    await expect(loginRow).toHaveCSS('background-color', wash);
  }
});

// The docs image of the built-in login pane (Q2 C): read-only Identity rows without the Models row, the
// read-only endpoint block with its disabled TEST CONNECTION and hint, the shared models table with the
// capability chips, Settings with the effort map, and the Context prompt section of the reserved @login
// key. The record carries the seeded triple with every capability on and the real 1000K default
// windows; sonnet sits in the one-changed state of the mockup (the expander open, the 40% soft chip
// lit, the hard limit at its inherited default with the ghost 75 and its lit chip naming the
// effective percent, the live line recounting in tokens).
test('connections login pane @docs', async ({ page }) => {
  writeConnections(CONNECTIONS, { login: { models: [
    { id: 'haiku', contextWindow: 1000000, capabilities: { vision: true, websearch: true } },
    { id: 'sonnet', contextWindow: 1000000, capabilities: { vision: true, websearch: true } },
    { id: 'opus', contextWindow: 1000000, capabilities: { vision: true, websearch: true } },
  ] } });
  await page.setViewportSize({ width: 1400, height: 1300 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Connections…' }).click();
  await expect(dlg(page)).toBeVisible();
  await dlg(page).locator('.cd-row.login').click();
  // the identity: the title row with the Built in chip, the read-only fact rows (no Models row), no form field
  await expect(dlg(page).locator('.lg-name')).toHaveText('Anthropic login');
  await expect(dlg(page).locator('.lg-head .chip')).toHaveText('Built in');
  for (const t of ['Your own Claude CLI login; not a stored connection', 'Claude Code', 'every squad that picks no connection'])
    await expect(dlg(page).locator('#connDetail')).toContainText(t);
  await expect(dlg(page).getByLabel('Name')).toHaveCount(0);
  // the endpoint block: read-only facts, TEST CONNECTION drawn disabled with its one-line hint
  await expect(dlg(page).locator('#connDetail')).toContainText('none: your own Claude CLI login');
  await expect(dlg(page).getByRole('button', { name: 'TEST CONNECTION' })).toBeDisabled();
  await expect(dlg(page).locator('#connDetail .cf-tres')).toHaveText('No endpoint to test: the login runs when a session does.');
  // the models table: the caption counts from the record, the three rows carry their chips lit
  const d = dlg(page).locator('#connDetail');
  await expect(d.locator('.cf-model')).toHaveCount(3);
  await expect(d.locator('.se-sec-c', { hasText: 'Ids the Anthropic login serves' })).toHaveText('Ids the Anthropic login serves. 3 models. An empty Label shows the id.');
  const sonnet = d.locator('.cf-model').nth(1); // the record's order: haiku, sonnet, opus
  await expect(sonnet.getByLabel('Model id')).toHaveValue('sonnet');
  await expect(sonnet.locator('.cf-caps .cf-chip').first()).toHaveClass(/on/); // lit = on
  // Settings: the effort inputs at the pass-through default
  await expect(dlg(page).getByLabel('medium sends')).toHaveValue('');
  // the one-changed state: sonnet's expander opens on the record's 1000K default window, the 40% soft
  // chip lights, and the hard limit stays at its inherited default: the empty field ghosts the 75 and
  // its chip stays lit, so the row reads the effective percent that the live line counts at
  await sonnet.getByRole('button', { name: 'Context limits' }).click();
  await expect(sonnet.locator('.cf-rx')).toBeVisible();
  await expect(sonnet.getByLabel('Context window, tokens')).toHaveValue('1000000'); // the record's 1000K default window
  await sonnet.getByRole('button', { name: '40%', exact: true }).click();
  await expect(sonnet.locator('.cf-pct').first().locator('.cf-live')).toHaveText('= 400000 tokens of 1000000');
  await expect(sonnet.getByLabel('Soft limit', { exact: true })).toHaveValue('40');
  await expect(sonnet.getByLabel('Hard limit', { exact: true })).toHaveValue(''); // hard stays at the inherited default
  await expect(sonnet.getByLabel('Hard limit', { exact: true })).toHaveAttribute('placeholder', '75'); // the ghost names it
  await expect(sonnet.locator('.cf-pct').nth(1).getByRole('button', { name: '75%', exact: true })).toHaveClass(/on/); // and its chip reads selected
  await expect(sonnet.locator('.cf-pct').nth(1).locator('.cf-live')).toHaveText('= 750000 tokens of 1000000'); // the 75 percent cut the tokens count at
  // the footer of the pane: CANCEL and SAVE, no DELETE CONNECTION (nothing is stored to delete)
  await expect(dlg(page).locator('.dlg-foot')).toContainText('CANCEL');
  await expect(dlg(page).locator('.dlg-foot')).toContainText('SAVE');
  await expect(dlg(page).locator('.dlg-foot')).not.toContainText('DELETE CONNECTION');
  // the login's own Context prompt section: the same block a stored connection has, keyed by the reserved @login id
  await expect(d.locator('.se-sec-t', { hasText: 'Context prompt' })).toBeVisible();
  await expect(d.getByLabel('System prompt')).toHaveValue(''); // no key: the empty default
  await expect(d.locator('.se-count')).toHaveText('0 / 4000');
  await fits(page);
  await stretch(page);
  await dlg(page).screenshot({ path: join(dir!, 'connections-login-pane.png') });
});
