import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, createWs, uniq, tmp, say, events, post } from '../helpers.ts';

test('create_workspace makes a workspace whose arbiter gets the task', async ({ page }) => {
  const project = tmp('cwproj'), notes = tmp('cwnotes');
  const ws = await createWs(page, uniq('cwold'), { project, notes });
  const name = uniq('cwnew');
  await say(page, ws, `tool mcp__jarvis__create_workspace ${JSON.stringify({ name, task: 'TASK-TEXT' })}`, 'result');
  await expect.poll(() => events(ws).some((e) => e.type === 'text' && e.text.startsWith(`created workspace ${name} (`))).toBe(true);

  const list = (await (await page.request.get('/api/workspaces')).json()).workspaces;
  const next = list.find((w: any) => w.name === name);
  expect(next).toMatchObject({ project, notes });
  const first = events(next.id).find((e) => e.type === 'routed');
  expect(first.from).toBe(`workspace:${ws}`);
  expect(first.text).toContain('TASK-TEXT');
  // Its own folder; the creator's stays as it was, and the new arbiter is told where the creator's files are.
  expect(existsSync(join(notes, 'workspaces', next.id, 'status.md'))).toBe(true);
  expect(readFileSync(join(notes, 'workspaces', ws, 'status.md'), 'utf8')).toContain(`Workspace id: ${ws}`);
  expect(first.text).toContain(`The creator's notes: ${join(notes, 'workspaces', ws)}`);
});

// The New workspace dialog (plan 3.12): the model, effort, connection and ceiling fields are gone; one
// squad radio list replaces them, the file default is preselected, and the POST body carries squadId only.
test('the New workspace dialog is a squad radio list, the default preselected, and it posts squadId only', async ({ page }) => {
  const other = uniq('nwsq');
  const r = await post(page, '/api/squads/create', { name: other, costCeilingUsd: 30, roles: [{ id: 'coder', description: 'Writes code.', model: 'sonnet' }] });
  expect(r.ok()).toBe(true);
  const otherId = (await r.json()).id;
  let body: any = null;
  page.on('request', (req) => { if (req.method() === 'POST' && req.url().endsWith('/api/workspaces')) body = JSON.parse(req.postData() ?? '{}'); });
  try {
    await page.goto('/');
    await page.locator('#tabs button', { hasText: '+' }).click();
    const dlg = page.locator('#newws');
    await expect(dlg).toBeVisible();
    const rows = dlg.locator('#wsSquads .sp-row');
    await expect(rows).toHaveCount(2);
    await expect(dlg.locator('label[for="wsName"]')).toHaveText('Name'); // sentence-case labels (F7)
    // N5-8: the Name input is a direct flex child of the form, so composer.css input{flex:1} collapses it
    // to its content unless the dialog opts out; it must render as tall as the folder fields beside it
    expect((await dlg.locator('#wsName').boundingBox())!.height).toBe(40);
    expect((await dlg.locator('#wsProject').boundingBox())!.height).toBe(40);
    await expect(dlg.locator('#wsSquadLbl .hint')).toHaveText('agents, models and ceiling come from it');
    await expect(rows.first()).toContainText('Default squad');
    await expect(rows.first().locator('input[type="radio"]')).toBeChecked(); // the file default is preselected
    await expect(rows.nth(1)).toContainText(other);
    await expect(rows.nth(1).locator('.sp-sub')).toHaveText('Ceiling $30. 1 role on Anthropic login. Arbiter: sonnet.');
    await expect(rows.first()).not.toContainText('JARVIS MODEL'); // the old fields are gone
    // N1/N3: the radio is a small circle, not a stretched field, and CREATE/CANCEL sit inside the dialog
    expect((await rows.first().locator('input[type="radio"]').boundingBox())!.width).toBeLessThan(30);
    const dlgBox = await dlg.boundingBox();
    for (const name of ['CREATE', 'CANCEL']) {
      const b = await dlg.getByRole('button', { name }).boundingBox();
      expect(b!.y + b!.height).toBeLessThanOrEqual(dlgBox!.y + dlgBox!.height + 1);
    }
    // N4: a footer bar with a separator above it, CANCEL then CREATE on the right, CREATE filled, CANCEL outlined
    const foot = dlg.locator('footer.dlg-foot');
    await expect(foot).toBeVisible();
    await expect(foot.locator('.dlg-right button')).toHaveText(['CANCEL', 'CREATE']);
    expect(await dlg.getByRole('button', { name: 'CANCEL' }).getAttribute('class')).toBe('btn');
    expect(await dlg.getByRole('button', { name: 'CREATE' }).getAttribute('class')).toBe('btn pri');
    expect(await foot.evaluate((f) => getComputedStyle(f).borderTopStyle)).not.toBe('none'); // the separator
    const footBox = await foot.boundingBox();
    const createBox = await dlg.getByRole('button', { name: 'CREATE' }).boundingBox();
    expect(createBox!.x + createBox!.width).toBeGreaterThan(footBox!.x + footBox!.width - 24); // right-aligned
    // W1: every row is fully above the footer bar, nothing overlapped or cut
    for (const l of ['Name', 'Project folder (optional)', 'Notes folder (optional)', 'Squad']) {
      const b = await dlg.locator('label', { hasText: l }).first().boundingBox();
      expect(b!.y + b!.height).toBeLessThanOrEqual(footBox!.y + 1);
    }
    const squadBox = await dlg.locator('#wsSquads').boundingBox();
    expect(squadBox!.y + squadBox!.height).toBeLessThanOrEqual(footBox!.y + 1);
    const name = uniq('nws');
    await dlg.locator('#wsName').fill(name);
    await rows.nth(1).locator('input[type="radio"]').check();
    await dlg.getByRole('button', { name: 'CREATE' }).click();
    await page.waitForFunction(() => !(document.getElementById('newws') as HTMLDialogElement).open);
    expect(Object.keys(body).sort()).toEqual(['name', 'notes', 'project', 'squadId']); // squadId only: no model, effort, connectionId, ceiling
    const list = (await (await page.request.get('/api/workspaces')).json()).workspaces as any[];
    const made = list.find((w) => w.name === name);
    expect(made?.squadId).toBe(otherId); // the workspace landed on the picked squad
    expect(made?.squadLabel).toBe(other);
    await post(page, '/api/workspaces/archive', { ws: made.id });
  } finally {
    await post(page, '/api/squads/delete', { id: otherId });
  }
});
