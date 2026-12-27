// The connstyle corpus gallery: the form sections and fields of the five scoped dialogs
// (#connDetail, #squadEdit, #runners, #collectors, #wsSetup) shot side by side, plus the automated
// DOM invariants of the written canonical spec (the DECISIONS.md connstyle section): the left
// header-column sections, the 140 px settings label column (the flexible 150 px one in Connections
// and Squads), the 84 px seconds boxes with the unit "s" inside, the 240 px text and secret fields,
// the 53x28 preset chips, the red rule on the row's second grid line, the DD-MM-YYYY HH:mm stamps
// and every field color from the tokens. Not part of `npm run e2e`; the pngs are never referenced by
// docs prose, they live in the notes gallery folder.
// Usage: SHOTS_DIR=<folder> E2E_PORT=4761 npm run shots:connstyle
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator } from '@playwright/test';
import { test, expect, createWs, patch, post, fakeRunnerSource, fakeMetricCollector, metricsUiOn, writeConnections, openSetup, type Page } from '../../e2e/helpers.ts';

const dir = process.env.SHOTS_DIR;
test.skip(!dir, 'usage: SHOTS_DIR=<folder> E2E_PORT=4761 npm run shots:connstyle');

// The whole file shares one server, so its tests run one after another and every test cleans up its
// workspaces (the shared-server pattern of scripts/shots/states-shots.spec.ts).
test.describe.configure({ mode: 'serial' });
test.use({ deviceScaleFactor: 4 }); // the gallery is close-ups of field rows: shoot them at 4x
if (dir) mkdirSync(dir, { recursive: true }); // without SHOTS_DIR every test skips: create nothing

// The seeded connection, in the shape of the states-shots sample: a vision chat model with reset
// 50/75, a wide-window model with reset 40/60 and one that would fail a live test (no test runs here).
const KEY = 'sk-shots-connstyle-0123456789abcd';
const MODELS = [
  { id: 'chat-pro', capabilities: { vision: true }, contextWindow: 200000, reset: { softPercent: 50, hardPercent: 75 }, pricing: { inputUsdPerMtok: 0.6, outputUsdPerMtok: 2.2 } },
  { id: 'open-pro', capabilities: { vision: false }, contextWindow: 1000000, reset: { softPercent: 40, hardPercent: 60 }, pricing: { inputUsdPerMtok: 1, outputUsdPerMtok: 3 } },
  { id: 'embed-lite', capabilities: { vision: false }, contextWindow: 128000 },
];
const GATEWAY = { id: 'shots-gw', name: 'Shots gateway', baseUrl: 'https://llm.example.com', apiKey: KEY, harness: 'claude-code', models: MODELS, effortMap: { low: 'low', medium: 'high', high: 'max' } };

const taken: string[] = [];
// The shots wait for the webfonts and a beat, so no screenshot shows fallback metrics or a half-rendered frame.
const shot = async (page: Page, name: string, loc?: Locator) => {
  await page.evaluate(() => (document as unknown as { fonts: { ready: Promise<unknown> } }).fonts.ready);
  await page.waitForTimeout(300);
  await (loc ?? page).screenshot({ path: join(dir!, `${name}.png`) });
  taken.push(name);
};

// The canonical invariants, asserted in the DOM (the ux-shots audit style, but a failed invariant
// fails the spec: this is the guard, not a report). `scope` is 'settings' for the 140 px grid rows of
// #runners/#collectors/#wsSetup, 'connstyle' for the flexible 150 px label of #connDetail/#squadEdit.
const AUDIT_FN = (root: Element, scope: string) => {
  const out: { rule: string; path: string }[] = [];
  const cs = (n: Element, p = '') => getComputedStyle(n, p);
  const vis = (n: Element) => { const r = n.getBoundingClientRect(); return r.width > 1 && r.height > 1 && cs(n).visibility !== 'hidden' && cs(n).display !== 'none'; };
  const pathOf = (n: Element) => {
    const parts: string[] = [];
    for (let c: Element | null = n, i = 0; i < 4 && c && c !== root; i++, c = c.parentElement) parts.unshift(c.className ? `${String(c.className).trim().split(/\s+/).slice(0, 2).join('.')}` : c.tagName.toLowerCase());
    return parts.join(' > ') || '(root)';
  };
  const off = (rule: string, n: Element) => out.push({ rule, path: pathOf(n) });
  // One probe per token: a throwaway div styled with the var resolves to the same computed string the
  // field carries, so the compare needs no color parsing.
  const probe = (prop: string, val: string) => { const d = document.createElement('div'); d.style.setProperty(prop, val); root.appendChild(d); const v = String(getComputedStyle(d)[prop as never]); d.remove(); return v; };
  const FILL = probe('background-color', 'var(--cyan-a03)');
  const LINE = probe('border-top-color', 'var(--line)');
  const LABEL = probe('color', 'var(--label)');
  const RED = probe('color', 'var(--red)');
  // Sections: the title and caption sit in a 200 px left column, the rows fill the right column.
  // Geometry is part of the canonical spec: the section padding is var(--pad) 0 8px, the column gap
  // 24 px, the body offset -6 px (padding and width were the most frequent past mistakes: any mixed
  // value inside one element class across the five dialogs fails here). Every row of the body column
  // starts at its left edge, and no label carries a reserved dot slot: an edit tints the row.
  for (const s of root.querySelectorAll('.se-sec')) {
    if (!vis(s)) continue;
    if (s.classList.contains('wide')) continue; // the Models table section stacks its title above the body
    if (cs(s).display !== 'flex') off('section is a left-header-column flex box', s);
    const h = s.querySelector(':scope > .se-sec-h');
    if (h && Math.round(h.getBoundingClientRect().width) !== 200) off(`section header column ${Math.round(h.getBoundingClientRect().width)} px, not 200`, h);
    if (cs(s).padding !== '14px 0px 8px') off(`section padding "${cs(s).padding}", not 14px 0 8px`, s);
    if (cs(s).rowGap !== '24px') off(`section gap ${cs(s).rowGap}, not 24px`, s);
    const b = s.querySelector(':scope > .se-sec-b');
    if (b && cs(b).marginTop !== '-6px') off(`section body offset ${cs(b).marginTop}, not -6px`, b);
    if (b) for (const row of b.children) {
      // only the pattern rows must start at the edge: an example line or a nested note may indent
      if (!vis(row) || !/^(se-row|se-lr|sw-row|runs-row|runs-ctl|sm-row|fail-box)/.test(String(row.className))) continue;
      if (Math.round(row.getBoundingClientRect().x) !== Math.round(b.getBoundingClientRect().x)) off('row starts off the section body column edge', row);
    }
  }
  // No label of the settings pattern reserves a dot slot: plain labels start flush at their row's
  // content edge (the body column's, plus the row's own 4 px inset where it has one), an edited row
  // carries the amber tint instead (the collectors list made the same trade in 1eb34fb).
  for (const l of root.querySelectorAll('.se-l, .sw-l, .runs-l, .sm-name')) {
    if (!vis(l)) continue;
    if (!['none', 'normal'].includes(String(cs(l, '::before').content))) off('label carries a reserved dot slot', l);
    const r = l.closest('.se-row, .sw-row, .runs-row, .runs-ctl, .sm-row');
    if (r) {
      const rr = r.getBoundingClientRect();
      const edge = Math.round(rr.x + parseFloat(cs(r).borderLeftWidth) + parseFloat(cs(r).paddingLeft));
      if (Math.round(l.getBoundingClientRect().x) !== edge) off('label starts off its row content edge (the body column edge)', l);
    }
  }
  // Rows: the settings grid's 140 px label column, the connstyle flexible 150 px label, the label
  // color, the validation rule on the second grid line in red while it shows, and the row rhythm:
  // padding var(--gap) 4px with a 1px var(--line) divider under every row.
  for (const r of root.querySelectorAll('.se-row')) {
    if (!vis(r)) continue;
    const l = r.querySelector(':scope > .se-l');
    if (scope === 'settings') {
      if (cs(r).display !== 'grid') off('row is a label-column grid', r);
      else if (cs(r).gridTemplateColumns.split(' ')[0] !== '140px') off(`label column "${cs(r).gridTemplateColumns}", not 140 px`, r);
      if (cs(r).columnGap !== '16px') off(`row label-to-field gap ${cs(r).columnGap}, not 16px`, r);
    } else {
      if (cs(r).display !== 'flex') off('row is a label-left flex box', r);
      if (l && Math.round(l.getBoundingClientRect().width) !== 150) off(`label ${Math.round(l.getBoundingClientRect().width)} px, not 150`, l);
      if (cs(r).columnGap !== '16px') off(`row label-to-field gap ${cs(r).columnGap}, not 16px`, r);
    }
    if (cs(r).padding !== '8px 4px') off(`row padding "${cs(r).padding}", not 8px 4px`, r);
    const lr = r.closest('.se-lr'); // the squads Limits row: its wrapper carries the divider, the inner row drops it
    const div = lr ?? r;
    const last = div.parentElement!.lastElementChild === div; // the section's own rule closes it: the last row drops its divider
    if (!last && (cs(div).borderBottomWidth !== '1px' || cs(div).borderBottomColor !== LINE)) off('row divider is not 1px var(--line)', div);
    if (l && cs(l).color !== LABEL) off('label color is not var(--label)', l);
    const rule = r.querySelector(':scope > .f-rule');
    if (rule && (rule.textContent || '').trim() && cs(rule).display !== 'none') {
      if (!cs(rule).gridColumn.startsWith('2')) off('validation rule is not on the second grid line', rule);
      if (cs(rule).color !== RED) off('validation rule color is not var(--red)', rule);
      if (cs(rule).padding !== '6px 0px 0px') off(`validation rule padding "${cs(rule).padding}", not 6px 0 0`, rule);
    }
  }
  // The field cell: the 8px gap between the fields of one row, the Limits rows included (their
  // preset chips are the canonical .pchip tier since the restyle).
  for (const f of root.querySelectorAll('.se-f')) {
    if (!vis(f)) continue;
    if (cs(f).rowGap !== '8px' || cs(f).columnGap !== '8px') off(`field cell gap ${cs(f).rowGap}/${cs(f).columnGap}, not 8px`, f);
  }
  // Fields: the seconds box with its unit, the preset chips, the shared box style from the tokens,
  // the 240 px text and secret fields, the 84 px seconds boxes (both only in the settings scope).
  for (const f of root.querySelectorAll('.se-f')) {
    if (!vis(f)) continue;
    for (const u of f.querySelectorAll('.numwrap > .unit')) {
      if ((u.textContent || '').trim() !== 's') off('seconds unit is not "s"', u);
      const inp = u.parentElement!.querySelector('input');
      if (inp && !inp.value.trim() && inp.placeholder && cs(u).display !== 'none') off('the unit shows over a placeholder', u);
    }
    for (const c of f.querySelectorAll('.pchip')) {
      if (!vis(c)) continue;
      const b = c.getBoundingClientRect();
      if (Math.round(b.width) !== 53 || Math.round(b.height) !== 28) off(`preset chip ${Math.round(b.width)}x${Math.round(b.height)}, not 53x28`, c);
      if (cs(c).padding !== '0px 10px') off(`preset chip padding "${cs(c).padding}", not 0 10px`, c);
    }
    for (const n of f.querySelectorAll('input, select, textarea')) {
      if (!vis(n) || (n as HTMLInputElement).type === 'checkbox') continue;
      const s = cs(n), cls = (n as HTMLElement).classList;
      if (s.padding !== '4px 8px') off(`field box padding "${s.padding}", not 4px 8px`, n);
      if (n.closest('.se-unit')) continue; // the squad unit box: the wrapper carries the fill and the border
      if (s.backgroundColor !== FILL) off('field fill is not var(--cyan-a03)', n);
      // the form opens with the first field focused: the cyan focus border is canonical, not drift
      if (n !== document.activeElement && s.borderTopColor !== LINE) off('field border is not var(--rule)', n);
      if (scope === 'settings' && (cls.contains('inp-text') || cls.contains('secret'))) {
        const w = Math.round(n.getBoundingClientRect().width);
        if (w !== 240) off(`text field ${w} px, not 240`, n);
      }
      if (cls.contains('secret') && (n as HTMLInputElement).type !== 'password') off('secret field is not a password input', n);
      if (scope === 'settings' && cls.contains('inp-num')) {
        const w = Math.round(n.getBoundingClientRect().width);
        if (w !== 84) off(`seconds box ${w} px, not 84`, n);
      }
    }
    for (const u of f.querySelectorAll('.se-unit')) {
      if (cs(u).backgroundColor !== FILL) off('unit-box fill is not var(--cyan-a03)', u);
      if (cs(u).borderTopColor !== LINE) off('unit-box border is not var(--rule)', u);
    }
  }
  return out;
};
const audit = (loc: Locator, scope: string) => loc.evaluate(AUDIT_FN, scope);

// The exact stamp of every Approved row: DD-MM-YYYY HH:mm, no relative wording anywhere.
const STAMP = /^[0-9]{2}-[0-9]{2}-[0-9]{4} [0-9]{2}:[0-9]{2}$/;
// The list re-renders on every data change, so a row click can be lost: select until the detail follows.
const select = async (row: Locator, wants: () => Locator, name: string) => {
  for (let i = 0; i < 5; i++) {
    if (await wants().textContent().catch(() => '') === name) break;
    await row.click().catch(() => {});
    await new Promise((r) => setTimeout(r, 200));
  }
  await expect(wants()).toHaveText(name);
};

const gear = (page: Page, item: string) => page.getByRole('menuitem', { name: item });

// The scene: one connection, one approved runner source, one approved collector with a stored secret,
// one workspace that runs both and shows the Metrics panel.
const runner = fakeRunnerSource({ description: 'Runs of the CI: builds, tests and deploys' });
const col = fakeMetricCollector({ description: 'Watches the queue depth of the deploy pipeline' });
let ws = '';
test('scene: a connection, an approved runner, an approved collector with a secret, a workspace', async ({ page }) => {
  test.setTimeout(120_000);
  writeConnections([GATEWAY]);
  await runner.approve(page);
  // a stored env value: the secret field keeps it and shows the "stored, leave empty to keep" hint
  const mf = join(col.dir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(mf, 'utf8'));
  manifest.env.set.API_TOKEN = 'tok-connstyle-42';
  writeFileSync(mf, JSON.stringify(manifest));
  col.set([{ id: 'depth', label: 'Pending tasks', value: 12 }]);
  await col.approve(page);
  ws = await createWs(page, 'connstyle');
  expect((await patch(page, '/api/runner-sources/enabled', { ws, runnerSources: [runner.name] })).ok()).toBe(true);
  expect((await patch(page, '/api/metric-collectors/enabled', { ws, metricCollectors: [col.name] })).ok()).toBe(true);
  await metricsUiOn(page, ws);
});

// Connections detail: the five sections of a stored gateway, the shared box style, the secret API key.
test('Connections detail: Identity, Endpoint, Models, Effort map, Context prompt', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto('/');
  await page.locator('#gear').click();
  await gear(page, 'Connections…').click();
  const dlg = page.locator('#connections');
  await expect(dlg).toBeVisible();
  await dlg.locator('.cd-row', { hasText: 'Shots gateway' }).click();
  await expect(dlg.getByLabel('Name')).toHaveValue('Shots gateway');
  const secs = () => dlg.locator('#connDetail .se-sec');
  await expect(secs()).toHaveCount(5);
  await expect(secs().locator('.se-sec-t')).toHaveText(['Identity', 'Endpoint', 'Models', 'Effort map', 'Context prompt']);
  await expect(dlg.getByLabel('API key')).toHaveAttribute('type', 'password');
  await expect(dlg.getByLabel('API key')).toHaveClass(/secret/);
  for (const [k, v] of [['low', 'low'], ['medium', 'high'], ['high', 'max']] as const) await expect(dlg.getByLabel(`${k} sends`)).toHaveValue(v);
  expect(await audit(dlg.locator('#connDetail'), 'connstyle')).toEqual([]);
  await shot(page, 'connstyle-connections-detail-1', secs().nth(0)); // Identity
  await shot(page, 'connstyle-connections-detail-2', secs().nth(1)); // Endpoint
  await shot(page, 'connstyle-connections-detail-3', secs().nth(2)); // Models (the wide section)
  await shot(page, 'connstyle-connections-detail-4', secs().nth(3)); // Effort map
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
});

// Squad edit: the General tab's three groups, then the Roles, Logists and Tools tabs. The list dialog
// keeps its 800 px, the edit dialog is min(1100px, 94vw).
test('Squad edit: the General groups, the Roles, Logists and Tools tabs', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto('/');
  await page.locator('#gear').click();
  await gear(page, 'Squads…').click();
  const list = page.locator('#squads');
  await expect(list).toBeVisible();
  expect(Math.round((await list.boundingBox())!.width)).toBe(800); // the Squads list dialog stays 800 px
  await list.locator('.sq-row', { hasText: 'Default squad' }).getByRole('button', { name: 'EDIT' }).click();
  const dlg = page.locator('#squadEdit');
  await expect(dlg).toBeVisible();
  expect(Math.round((await dlg.boundingBox())!.width)).toBe(1100); // min(1100px, 94vw) at 1400
  await expect(page.locator('#squadEditSub')).toHaveText('Default squad');
  const secs = () => dlg.locator('.se-sec');
  await expect(secs().locator('.se-sec-t')).toHaveText(['Squad', 'Arbiter', 'Limits']);
  await expect(dlg.getByLabel('Squad name')).toHaveValue('Default squad');
  expect(await audit(dlg, 'connstyle')).toEqual([]);
  await shot(page, 'connstyle-squad-general-1', secs().nth(0)); // Squad
  await shot(page, 'connstyle-squad-general-2', secs().nth(1)); // Arbiter
  await shot(page, 'connstyle-squad-general-3', secs().nth(2)); // Limits (unit boxes and chips)
  for (const [i, [tab, name]] of [['Roles', 'roles'], ['Logists', 'logists'], ['Tools', 'tools']].entries()) {
    await dlg.getByRole('tab', { name: tab }).click();
    await expect(dlg.getByRole('tab', { name: tab })).toHaveAttribute('aria-selected', 'true');
    if (tab === 'Tools') {
      // the server list keeps its row dividers, but the last row drops the one before ADD SERVER
      const cats = dlg.locator('.se-cat');
      const n = await cats.count();
      expect(n).toBeGreaterThan(0);
      for (let k = 0; k < n; k++) await expect(cats.nth(k)).toHaveCSS('border-bottom-width', k === n - 1 ? '0px' : '1px');
    }
    await shot(page, `connstyle-squad-${name}-${4 + i}`, dlg.locator('.se-panel').first());
  }
  await dlg.getByRole('button', { name: 'CANCEL' }).click();
  await expect(dlg).not.toBeVisible();
});

// Runners: the Settings tab of the global dialog, with the Queue tick row only there, the 84 px
// seconds boxes, the preset chips, the invalid field's red rule on the second grid line, the Facts
// with the exact Approved stamp.
test('Runners settings: the fields, the presets, the invalid rule, the Facts', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto('/');
  await page.locator('#gear').click();
  await gear(page, 'Runners…').click();
  const dlg = page.locator('#runners');
  await expect(dlg).toBeVisible();
  const detail = () => dlg.locator('.md-detail');
  const row = dlg.locator(`.md-row[data-name="${runner.name}"]`);
  await select(row, () => detail().locator('h4 .rd-name'), runner.name);
  await expect(detail().getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true');
  await expect(detail().locator('.se-sec-t')).toHaveText(['Runner settings', 'Facts']);
  const fields = () => detail().locator('.se-sec', { hasText: 'Runner settings' });
  await expect(fields().getByLabel('Label')).toHaveAttribute('placeholder', runner.name);
  await expect(fields().getByLabel('Poll every')).toHaveValue('1');
  await expect(fields().locator('.se-row', { hasText: 'Poll every' }).locator('.unit')).toBeVisible(); // the unit "s" inside a filled box
  await expect(fields().locator('.se-row', { hasText: 'Poll every' }).locator('.pchip')).toHaveText(['15', '30', '60', '120']);
  // the Queue tick row only exists in the global dialog; an empty box hides its unit (the placeholder rule)
  const qt = () => fields().locator('.se-row', { hasText: 'Queue tick' });
  await expect(qt()).toHaveCount(1);
  await expect(qt().locator('input')).toHaveValue('');
  await expect(qt().locator('.unit')).toBeHidden();
  await expect(fields().getByLabel('Keep logs')).toHaveValue('50');
  await expect(detail().locator('.se-row', { hasText: 'Approved' }).locator('.se-v')).toHaveText(STAMP);
  expect(await audit(detail(), 'settings')).toEqual([]);
  await shot(page, 'connstyle-runners-settings-1', fields());
  await shot(page, 'connstyle-runners-settings-2', detail().locator('.se-sec', { hasText: 'Facts' }));
  // an invalid value: the plain-word rule on the row's second grid line, SAVE blocked until it clears
  await fields().getByLabel('Poll every').fill('999999');
  const rule = () => fields().locator('.f-rule.err');
  await expect(rule()).toBeVisible();
  await expect(rule()).toContainText('Poll every must be a number of seconds');
  expect(await audit(detail(), 'settings')).toEqual([]);
  await expect(dlg.getByRole('button', { name: 'Save' })).toBeDisabled();
  await fields().getByLabel('Poll every').fill('');
  await expect(rule()).toBeHidden();
  await shot(page, 'connstyle-runners-settings-3', detail().locator('.rd-tab').first());
  await page.keyboard.press('Escape'); // the poll edit is still pending: the dirty bar holds the dialog open
  if (await dlg.locator('.dlg-dirty-t').isVisible()) await dlg.getByRole('button', { name: 'Discard' }).click();
  await expect(dlg).not.toBeVisible();
});

// Metric collectors: the Settings tab with the Run settings section (the secret env field with the
// "stored, leave empty to keep" placeholder as its only hint) and the About section with the Commit
// row and the exact Approved stamp.
test('Metric collectors settings: scope, Run settings with the secret, About', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto('/');
  await page.locator('#gear').click();
  await gear(page, 'Metric collectors…').click();
  const dlg = page.locator('#collectors');
  await expect(dlg).toBeVisible();
  const detail = () => dlg.locator('.md-detail');
  const row = dlg.locator(`.md-row[data-name="${col.name}"]`);
  await select(row, () => detail().locator('.coll-name'), col.name);
  await expect(detail().getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true');
  await expect(detail().locator('.se-sec-t')).toHaveText(['Status and scope', 'Run settings', 'About']);
  // the Runs control sits in the section's body column (never a squeezed flex sibling of the header)
  const scopeSec = () => detail().locator('.se-sec', { hasText: 'Status and scope' });
  await expect(scopeSec().locator('.se-sec-b > .runs-ctl')).toHaveCount(1);
  await expect(scopeSec().locator(':scope > .runs-ctl')).toHaveCount(0);
  const run = () => detail().locator('.se-sec', { hasText: 'Run settings' });
  await expect(run().getByLabel('Label')).toBeVisible();
  await expect(run().locator('.se-row', { hasText: 'Poll every' }).locator('.pchip')).toHaveText(['15', '30', '60', '120']);
  await expect(run().locator('.se-row', { hasText: 'Timeout' }).locator('.pchip')).toHaveText(['30', '60', '120', '300']);
  const secret = () => run().getByLabel('env API_TOKEN');
  await expect(secret()).toHaveAttribute('type', 'password');
  await expect(secret()).toHaveClass(/secret/);
  await expect(secret()).toHaveAttribute('placeholder', 'stored, leave empty to keep');
  const about = () => detail().locator('.se-sec', { hasText: 'About' });
  await expect(about().locator('.se-row', { hasText: 'Commit' }).locator('.se-v')).toHaveText(/^[0-9a-f]{8}$/);
  await expect(about().locator('.se-row', { hasText: 'Approved' }).locator('.se-v')).toHaveText(STAMP);
  expect(await audit(detail(), 'settings')).toEqual([]);
  await shot(page, 'connstyle-collectors-settings-1', detail().locator('.se-sec', { hasText: 'Status and scope' }));
  await shot(page, 'connstyle-collectors-settings-2', run());
  await shot(page, 'connstyle-collectors-settings-3', about());
  // an edited settings row carries the amber tint (the list-row trade: the edit marks its own row),
  // never a reserved dot slot: the label stays flush at the body column edge
  const pollRow = run().locator('.se-row[data-field="pollS"]');
  await run().getByLabel('Poll every').fill('45');
  await expect(pollRow).toHaveClass(/chg/);
  await expect(pollRow).toHaveCSS('background-color', /rgba\(255, 181, 71/);
  expect(await audit(detail(), 'settings')).toEqual([]);
  await page.keyboard.press('Escape'); // the poll edit is pending: the dirty bar holds the dialog open
  if (await dlg.locator('.dlg-dirty-t').isVisible()) await dlg.getByRole('button', { name: 'Discard' }).click();
  await expect(dlg).not.toBeVisible();
});

// Workspace setup: the Settings sub-tabs of the Runners and Metric collectors tabs (the per-workspace
// scope: no Queue tick row) and the Panel metrics tab, the one settings surface without connstyle rows.
test('Workspace setup: the Runners and Metric collectors Settings tabs, the Panel metrics tab', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 1000 });
  await page.goto('/');
  await openSetup(page, ws, 'runners');
  const dlg = page.locator('#wsSetup');
  await expect(dlg).toBeVisible();
  const host = () => dlg.locator('.ws-host:not(.off)');
  const detail = () => host().locator('.md-detail').first();
  const pick = async (name: string, wants: () => Locator) => select(host().locator(`.md-row[data-name="${name}"]`), wants, name);
  // Runners: Label and Poll every on the shared grid, no Queue tick (a per-workspace override has none)
  await pick(runner.name, () => detail().locator('h4 .rd-name'));
  await expect(detail().getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true');
  await expect(detail().locator('.se-sec-t')).toHaveText(['Runner settings', 'Facts']);
  await expect(detail().getByLabel('Poll every')).toHaveValue('1');
  await expect(detail().getByLabel('Queue tick')).toHaveCount(0);
  await expect(detail().locator('.se-row', { hasText: 'Approved' }).locator('.se-v')).toHaveText(STAMP);
  expect(await audit(detail(), 'settings')).toEqual([]);
  await shot(page, 'connstyle-wssetup-runners-1', detail().locator('.se-sec', { hasText: 'Runner settings' }));
  await shot(page, 'connstyle-wssetup-runners-2', detail().locator('.se-sec', { hasText: 'Facts' }));
  // Metric collectors: the same Run settings and About sections inside the workspace scope
  await dlg.locator('.ws-tabs').getByRole('tab', { name: 'Metric collectors' }).click();
  await pick(col.name, () => detail().locator('.coll-name'));
  await expect(detail().getByRole('tab', { name: 'Settings' })).toHaveAttribute('aria-selected', 'true');
  await expect(detail().locator('.se-sec-t')).toHaveText(['Status and scope', 'Run settings', 'About']);
  // the workspace switch sits in the section's body column: no flex-squeeze indent next to the
  // header column, and the last-row rule drops its own border so the section keeps one rule
  const scopeSec = () => detail().locator('.se-sec', { hasText: 'Status and scope' });
  await expect(scopeSec().locator('.se-sec-b > .sw-row')).toHaveCount(1);
  await expect(scopeSec().locator(':scope > .sw-row')).toHaveCount(0);
  await expect(scopeSec().locator('.sw-row')).toHaveCSS('border-bottom-width', '0px');
  expect(Math.round((await scopeSec().locator('.sw-row').boundingBox())!.x)).toBe(Math.round((await scopeSec().locator('.se-sec-b').boundingBox())!.x));
  const secret = () => detail().getByLabel('env API_TOKEN');
  await expect(secret()).toHaveAttribute('type', 'password');
  await expect(secret()).toHaveAttribute('placeholder', 'stored, leave empty to keep');
  await expect(detail().locator('.se-row', { hasText: 'Approved' }).locator('.se-v')).toHaveText(STAMP);
  expect(await audit(detail(), 'settings')).toEqual([]);
  await shot(page, 'connstyle-wssetup-collectors-1', detail().locator('.se-sec', { hasText: 'Status and scope' }));
  await shot(page, 'connstyle-wssetup-collectors-2', detail().locator('.se-sec', { hasText: 'Run settings' }));
  await shot(page, 'connstyle-wssetup-collectors-3', detail().locator('.se-sec', { hasText: 'About' }));
  // Panel metrics: the layout tab, the settings surface with no connstyle rows
  await dlg.locator('.ws-tabs').getByRole('tab', { name: 'Panel metrics' }).click();
  await expect(host().locator('.mt-crow[data-name="' + col.name + '"]')).toBeVisible();
  // the checkbox column keeps the standard row-level right inset (the 14px of the .mt-crow rows),
  // never the pane edge: the Shown header and the boxes sit 14px inside their row
  await expect(host().locator('.mt-cols')).toHaveCSS('padding-right', '14px');
  for (const r of await host().locator('.mt-mrow').all()) await expect(r).toHaveCSS('padding-right', '14px');
  const inset = await host().evaluate(() => {
    const row = document.querySelector('#wsSetup .ws-host:not(.off) .mt-mrow')!;
    const box = row.querySelector('.mt-mbox input') ?? row.querySelector('.mt-mbox')!;
    return row.getBoundingClientRect().right - box.getBoundingClientRect().right;
  });
  expect(inset).toBeGreaterThanOrEqual(14);
  await shot(page, 'connstyle-wssetup-metrics-1', host());
  await page.keyboard.press('Escape');
  await expect(dlg).not.toBeVisible();
  await post(page, '/api/workspaces/archive', { ws }); // the workspace served its only consumer: leave the server as it booted
});

// The self-check: every gallery png exists and is non-trivially sized; the mapping lands in manifest-connstyle.json.
const SHOTS = [
  'connstyle-connections-detail-1', 'connstyle-connections-detail-2', 'connstyle-connections-detail-3', 'connstyle-connections-detail-4',
  'connstyle-squad-general-1', 'connstyle-squad-general-2', 'connstyle-squad-general-3', 'connstyle-squad-roles-4', 'connstyle-squad-logists-5', 'connstyle-squad-tools-6',
  'connstyle-runners-settings-1', 'connstyle-runners-settings-2', 'connstyle-runners-settings-3',
  'connstyle-collectors-settings-1', 'connstyle-collectors-settings-2', 'connstyle-collectors-settings-3',
  'connstyle-wssetup-runners-1', 'connstyle-wssetup-runners-2', 'connstyle-wssetup-collectors-1', 'connstyle-wssetup-collectors-2', 'connstyle-wssetup-collectors-3', 'connstyle-wssetup-metrics-1',
];
test('the report: every shot exists', () => {
  const missing = SHOTS.filter((n) => !taken.includes(n));
  expect(missing, `missing shots: ${missing.join(', ')}`).toEqual([]);
});
test.afterAll(() => {
  if (!dir) return;
  const map: Record<string, string> = {};
  for (const s of SHOTS) {
    const f = join(dir, `${s}.png`);
    const size = statSync(f).size; // a missing png fails the run here
    expect(size, `${s}.png is only ${size} bytes`).toBeGreaterThan(2048);
    map[s] = f;
    console.log(`${s} -> ${f} (${size} bytes)`);
  }
  writeFileSync(join(dir, 'manifest-connstyle.json'), `${JSON.stringify(map, null, 2)}\n`);
});
