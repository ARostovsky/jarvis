// Screenshots of the Connections dialog (docs/screenshots/*.png) for the docs. Not part of `npm run e2e`.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4741 npm run shots:connections
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, post, writeConnections, type Page } from '../../e2e/helpers.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4741 npm run shots:connections');

// The seeded gateway: three models that show what a row carries (vision flag, context window, prices incl.
// the cache read, reset percents, a display label on the first row), plus a non-default effortMap. One name
// across every docs shot ('Team gateway', the squads shots name it too) and a squad that uses it, so the
// row never says 'Not used by any squad'; every model carries its full pricing, so no 'optional' placeholder
// peeks out of a price field.
const GATEWAY = {
  id: 'company-gw',
  name: 'Team gateway',
  baseUrl: 'https://llm.example.com',
  apiKey: 'sk-shots-0123456789abcdef',
  harness: 'claude-code',
  models: [
    { id: 'qwen3-max', label: 'Qwen3 Max', capabilities: { vision: true }, contextWindow: 200000, reset: { softPercent: 50, hardPercent: 75 }, pricing: { inputUsdPerMtok: 0.6, outputUsdPerMtok: 2.2, cacheReadUsdPerMtok: 0.06 } },
    { id: 'qwen-flash', capabilities: { vision: false }, contextWindow: 128000, reset: { softPercent: 30, hardPercent: 60 }, pricing: { inputUsdPerMtok: 0.15, outputUsdPerMtok: 0.8, cacheReadUsdPerMtok: 0.015 } },
    { id: 'qwen2.5-72b', label: 'Qwen2.5 72B', capabilities: { vision: false }, contextWindow: 128000, pricing: { inputUsdPerMtok: 1, outputUsdPerMtok: 3, cacheReadUsdPerMtok: 0.1 } },
  ],
  effortMap: { low: 'low', medium: 'high', high: 'max' },
};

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
  writeConnections([GATEWAY]);
  // the seeded context prompt (the squads store): the section shows a real text and its live counter
  expect((await post(page, '/api/connections/update', { ...GATEWAY, apiKey: '', contextPrompt: PROMPT })).ok()).toBe(true);
  // the squad of the squads shots: the gateway is in use, its row says so
  expect((await post(page, '/api/squads/create', { name: 'Migration crew', costCeilingUsd: 40, roles: [{ id: 'migration-coder', description: 'Ports modules to the new API, on the team gateway.', model: 'qwen2.5-72b', connection: 'company-gw' }] })).ok()).toBe(true);
  await page.setViewportSize({ width: 1400, height: 1300 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Connections…' }).click();
  // the dialog opened with the built-in login row and the rich gateway row beside it
  await expect(dlg(page)).toBeVisible();
  await expect(dlg(page).locator('.cd-row.login .cd-name')).toHaveText('Anthropic login');
  const row = dlg(page).locator('.cd-row', { hasText: 'Team gateway' });
  await expect(row).toContainText('3 models, Claude Code');
  await expect(row).toContainText('Used by Migration crew');
  await row.click();
  // the form of the picked connection: the four sections, the read-only harness, the one TEST CONNECTION button
  await expect(dlg(page).getByLabel('Name')).toHaveValue('Team gateway');
  await expect(dlg(page).locator('.cf-model')).toHaveCount(3);
  // the Label column: the first row's display label is set, the others fall back to their ids
  await expect(dlg(page).locator('.cf-model').first().getByLabel('Display label')).toHaveValue('Qwen3 Max');
  await expect(dlg(page).locator('.cf-model').nth(1).getByLabel('Display label')).toHaveValue('');
  await expect(dlg(page).locator('.cf-model').nth(1).getByLabel('Display label')).toHaveAttribute('placeholder', 'qwen-flash');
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
  // the opened Context limits expander of the first model: percent inputs with the live token count
  const model = dlg(page).locator('.cf-model').first();
  await model.getByRole('button', { name: 'Context limits' }).click();
  await expect(model.locator('.cf-rx')).toBeVisible();
  await expect(model.getByLabel('Soft limit')).toHaveValue('50');
  await expect(model.getByLabel('Hard limit')).toHaveValue('75');
  await expect(model.locator('.cf-pct').first().locator('.cf-live')).toHaveText('= 100000 tokens of 200000');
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
// key. The record carries the seeded triple with every capability on; sonnet sits in the one-changed
// state of the mockup (window 200000 entered, the expander open, the 40% soft chip lit, the live line
// recounting in tokens).
test('connections login pane @docs', async ({ page }) => {
  writeConnections([GATEWAY], { login: { models: [
    { id: 'haiku', contextWindow: 180000, capabilities: { vision: true, websearch: true } },
    { id: 'sonnet', contextWindow: 180000, capabilities: { vision: true, websearch: true } },
    { id: 'opus', contextWindow: 180000, capabilities: { vision: true, websearch: true } },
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
  // the one-changed state: sonnet gets its window, the expander opens, the 40% soft chip lights
  await sonnet.getByLabel('Context window, tokens').fill('200000');
  await sonnet.getByRole('button', { name: 'Context limits' }).click();
  await expect(sonnet.locator('.cf-rx')).toBeVisible();
  await sonnet.getByRole('button', { name: '40%', exact: true }).click();
  await expect(sonnet.locator('.cf-pct').first().locator('.cf-live')).toHaveText('= 80000 tokens of 200000');
  await expect(sonnet.getByLabel('Soft limit', { exact: true })).toHaveValue('40');
  await expect(sonnet.getByLabel('Hard limit', { exact: true })).toHaveValue(''); // hard stays at the inherited default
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
