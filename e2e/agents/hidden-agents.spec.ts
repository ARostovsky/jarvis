import { execFileSync } from 'node:child_process';
import { test, expect, createWs, open, tab, tmp, uniq, say, post, events, type Page } from '../helpers.ts';

// Pushes an agent across the 10-minute line without waiting: two status flips with an old `at` leave
// `since` 20 minutes ago, so the agent counts as long-stopped and lands in the gray pool.
const stopOld = (page: Page, id: string) => page.evaluate((k) => {
  const old = Date.now() - 20 * 60 * 1000;
  (window as any).handlers.status({ agentId: k, status: 'running', at: old });
  (window as any).handlers.status({ agentId: k, status: 'stopped', at: old });
}, id);
// The dimmed-idle twin of stopOld: idle across the 10-minute line, still hideable, without waiting.
const idleOld = (page: Page, id: string) => page.evaluate((k) => {
  const old = Date.now() - 29 * 60 * 1000;
  (window as any).handlers.status({ agentId: k, status: 'running', at: old });
  (window as any).handlers.status({ agentId: k, status: 'idle', at: old });
}, id);
const makeRepo = () => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  return repo;
};
const spawned = (ws: string, name: string) => () => events(ws).find((e) => e.type === 'spawned' && e.agent.name === name)?.agent.id;
const idleIs = (ws: string, id: string) => expect.poll(() => events(ws).some((e) => e.type === 'status' && e.agentId === id && e.status === 'idle')).toBe(true);
// The gray geometry the vision round pinned, in world points (the authored translate, not the
// mid-transition matrix): every revealed gray node, every visible gray handle (a node's own g offset by
// its badge, the core's at the origin), how many visible links pass inside another node's ring
// (r 38) with their own two ends excluded, and the dotted trail #grayArcs: its ellipse segments,
// how far the revealed moons sit off them, and the world points where it ends (the handle must
// terminate it). The handle must sit next to the last revealed node of its own arc (one GAP at
// most), and no link may cross a node it does not touch.
const grayGeo = (page: Page) => page.evaluate(() => {
  const at = (n: Element) => {
    const m = /translate\(([^,]+)px, ([^)]+)px\)/.exec((n as HTMLElement).style.transform)!;
    return { x: +m[1], y: +m[2] };
  };
  const nodes = [...document.querySelectorAll('#nodes .node:not(.folded)')].map(at);
  const moons = [...document.querySelectorAll('#nodes .node.gray:not(.folded)')].map(at);
  // The label rules of place(): no gray link runs under the core's JARVIS name (the fresh cyan
  // ones keep their historic crossing), no link runs under its own node's caption lines, and no
  // visible name runs wider than its ring.
  const raw = [...document.querySelectorAll('#nodes .node')];
  const rlinks = [...document.querySelectorAll('#links .link')];
  const hits = (x1: number, y1: number, x2: number, y2: number, x0: number, y0: number, x3: number, y3: number) => {
    const dx = x2 - x1, dy = y2 - y1;
    let t0 = 0, t1 = 1;
    for (const [p, q] of [[-dx, x1 - x0], [dx, x3 - x1], [-dy, y1 - y0], [dy, y3 - y1]]) {
      if (!p) { if (q < 0) return false; continue; }
      const r = q / p;
      if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
      else { if (r < t0) return false; if (r < t1) t1 = r; }
    }
    return true;
  };
  const seg = (l: Element) => l as SVGLineElement;
  const labelHits = rlinks.filter((l) => { // the gray links alone: the fresh cyan ones keep their historic crossing of the core's name
    if (l.classList.contains('folded') || !l.classList.contains('gray')) return false;
    const s = seg(l);
    return hits(+s.getAttribute('x1')!, +s.getAttribute('y1')!, +s.getAttribute('x2')!, +s.getAttribute('y2')!, -72, 128, 72, 162);
  }).length;
  const capHits = rlinks.filter((l, i) => {
    const n = raw[i];
    if (!n || n.classList.contains('folded') || l.classList.contains('folded')) return false;
    const s = seg(l), m = /translate\(([^,]+)px, ([^)]+)px\)/.exec((n as HTMLElement).style.transform)!;
    const px = +m[1], py = +m[2];
    return hits(+s.getAttribute('x1')!, +s.getAttribute('y1')!, +s.getAttribute('x2')!, +s.getAttribute('y2')!, px - 96, py + 56, px + 96, py + 100);
  }).length;
  const nameHits = raw.filter((n) => !n.classList.contains('folded') && (n.children[2] as SVGTextElement).getBBox().width > 78).length;
  const handles = [...document.querySelectorAll('#nodes .badge.gray:not(.folded), #core .badge.gray:not(.folded)')].map((h) => {
    const c = h.children[0] as SVGCircleElement;
    const host = h.closest('.node');
    const off = { x: +c.getAttribute('cx')!, y: +c.getAttribute('cy')! };
    return host ? { x: at(host).x + off.x, y: at(host).y + off.y } : off; // the core sits at the origin
  });
  const crossings = [...document.querySelectorAll('#links .link:not(.folded)')].filter((l) => {
    const s = l as SVGLineElement;
    const x1 = +s.getAttribute('x1')!, y1 = +s.getAttribute('y1')!, x2 = +s.getAttribute('x2')!, y2 = +s.getAttribute('y2')!;
    const dx = x2 - x1, dy = y2 - y1, len = dx * dx + dy * dy || 1;
    return nodes.some((n) => {
      if (Math.hypot(n.x - x1, n.y - y1) < 60 || Math.hypot(n.x - x2, n.y - y2) < 60) return false; // its own two ends
      const t = Math.max(0, Math.min(1, ((n.x - x1) * dx + (n.y - y1) * dy) / len));
      return Math.hypot(n.x - (x1 + t * dx), n.y - (y1 + t * dy)) < 38;
    });
  }).length;
  const d = (document.querySelector('#grayArcs') as SVGPathElement).getAttribute('d') ?? '';
  const arcs = [...d.matchAll(/A ([\d.]+) ([\d.]+) /g)].map((m) => ({ rx: +m[1]!, ry: +m[2]! }));
  const ends = d.split('M ').slice(1).map((s) => { const n = s.trim().split(' '); return { x: +n[n.length - 2]!, y: +n[n.length - 1]! }; });
  const off = arcs.length ? Math.max(...moons.map((m) => Math.min(...arcs.map((a) => Math.abs(Math.hypot(m.x / a.rx, m.y / a.ry) - 1))))) : 1;
  return { nodes, moons, handles, crossings, d, ends, off, labelHits, capHits, nameHits };
});
const near = (geo: Awaited<ReturnType<typeof grayGeo>>, i: number) =>
  Math.min(...geo.moons.map((m) => Math.hypot(m.x - geo.handles[i]!.x, m.y - geo.handles[i]!.y)));

test('an agent hidden by hand stays hidden after switching workspace and back', async ({ page }) => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const a = uniq('hid'), b = uniq('oth');
  const id = await createWs(page, a, { project: repo });
  await createWs(page, b);
  await open(page, a);
  await say(page, id, 'tool mcp__jarvis__spawn_agent {"name":"helper","task":"say helper done"}');
  const node = page.locator('#nodes .node', { hasText: 'helper' });
  const spawned = () => events(id).find((e) => e.type === 'spawned' && e.agent.name === 'helper')?.agent.id;
  await expect.poll(spawned).toBeTruthy();
  const helper = spawned();
  await expect.poll(() => events(id).some((e) => e.type === 'status' && e.agentId === helper && e.status === 'idle')).toBe(true);

  await node.dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: 'Hide', exact: true }).click();
  await expect(node).toHaveClass(/folded/);

  await tab(page, b).click();
  await tab(page, a).click();
  await expect(page.locator('#log .report')).toContainText(`⇐ ${helper}: [agent ${helper} finished`); // replay reached the report line, after the busy stretch (the body waits behind the unfold)
  await expect(node).toHaveClass(/folded/); // replayed busy history must not unhide it
  expect(await page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}'), `jarvis.hidden.${id}`)).toHaveProperty(helper);

  // Live work brings it back.
  expect((await post(page, '/api/send', { ws: id, id: helper, text: 'say again' })).ok()).toBe(true);
  await expect(node).not.toHaveClass(/folded/);
});

// A guard: without the fix this passes too, since the unhide also happens when the work comes in while the workspace is open.
test('an agent hidden by hand comes back when it got work while another workspace was open', async ({ page }) => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const a = uniq('away'), b = uniq('oth');
  const id = await createWs(page, a, { project: repo });
  await createWs(page, b);
  await open(page, a);
  await say(page, id, 'tool mcp__jarvis__spawn_agent {"name":"helper","task":"say helper done"}');
  const node = page.locator('#nodes .node', { hasText: 'helper' });
  await expect(node).toBeVisible();
  const helper = events(id).find((e) => e.type === 'spawned' && e.agent.name === 'helper').agent.id;
  await expect.poll(() => events(id).some((e) => e.type === 'status' && e.agentId === helper && e.status === 'idle')).toBe(true);
  await node.dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: 'Hide', exact: true }).click();
  await expect(node).toHaveClass(/folded/);

  await tab(page, b).click();
  expect((await post(page, '/api/send', { ws: id, id: helper, text: 'say again' })).ok()).toBe(true);
  await expect.poll(() => events(id).filter((e) => e.type === 'status' && e.agentId === helper && e.status === 'idle').length).toBe(2);
  await tab(page, a).click();
  await expect(page.locator('#log .report').first()).toBeAttached(); // replay is through
  await expect(node).not.toHaveClass(/folded/);
});

test('a hand-set expand of a lead survives a workspace switch', async ({ page }) => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const a = uniq('exp'), b = uniq('oth');
  const id = await createWs(page, a, { project: repo });
  await createWs(page, b);
  await open(page, a);
  const leadTask = `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'child', task: 'say child done' })}\nsay lead done`;
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'lead', task: leadTask, lead: true })}`);
  const lead = page.locator('#nodes .node', { hasText: 'lead' }), child = page.locator('#nodes .node', { hasText: 'child' });
  const spawnedChild = () => events(id).find((e) => e.type === 'spawned' && e.agent.name === 'child')?.agent.id;
  await expect.poll(spawnedChild).toBeTruthy();
  const childId = spawnedChild();
  await expect.poll(() => events(id).some((e) => e.type === 'status' && e.agentId === childId && e.status === 'idle')).toBe(true);
  await expect(child).toHaveClass(/folded/); // idle lead: auto fold
  await lead.locator('.badge:not(.gray)').dispatchEvent('pointerdown');
  await expect(child).not.toHaveClass(/folded/);

  await tab(page, b).click();
  await tab(page, a).click();
  await expect(page.locator('#log .report').first()).toBeAttached(); // replay is through
  await expect(child).not.toHaveClass(/folded/); // replay passes through a busy lead stretch that must not drop the override
});

test('an agent hidden before hide times were stored stays hidden on replay and comes back with live work', async ({ page }) => {
  const repo = tmp('repo');
  const g = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe' });
  g('init', '-q');
  g('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const a = uniq('old');
  const id = await createWs(page, a, { project: repo });
  await say(page, id, 'tool mcp__jarvis__spawn_agent {"name":"helper","task":"say helper done"}');
  const spawned = () => events(id).find((e) => e.type === 'spawned' && e.agent.name === 'helper')?.agent.id;
  await expect.poll(spawned).toBeTruthy();
  const helper = spawned();
  await expect.poll(() => events(id).some((e) => e.type === 'status' && e.agentId === helper && e.status === 'idle')).toBe(true);
  await page.addInitScript(([k, h]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, JSON.stringify({ [h]: true })); }, [`jarvis.hidden.${id}`, helper]);
  await open(page, a);
  const node = page.locator('#nodes .node', { hasText: 'helper' });
  await expect(page.locator('#log .report').first()).toBeAttached(); // replay is through
  await expect(node).toHaveClass(/folded/);

  expect((await post(page, '/api/send', { ws: id, id: helper, text: 'say again' })).ok()).toBe(true);
  await expect(node).not.toHaveClass(/folded/);
});

// Q5=C: no second badge on a folded node; an unfolded fan splits its moons into a bright inner arc of
// fresh ones and a gray outer arc of the three NEWEST long-stopped ones (10 minutes since the last
// status change, the same clock as the auto-hide). The pool's two gray controls, by zero rule: the
// rim badge, the parked '+N' on the lead's own rim while closed and the '−' in the same rim spot
// while open;
// the arc-end remainder '+N' with what the open pool still hides, one click three more out, gone when
// nothing remains.
test('a lead fan pages its long-stopped moons newest-first behind the gray controls', async ({ page }) => {
  const name = uniq('grayfan');
  const id = await createWs(page, name, { project: makeRepo() });
  await open(page, name);
  const spawnKid = (n: string) => `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: n, task: `say ${n} done` })}`;
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'lead', task: `${spawnKid('kid')}\n${spawnKid('old1')}\n${spawnKid('old2')}\n${spawnKid('old3')}\n${spawnKid('old4')}\nsay lead done`, lead: true })}`);
  const lead = page.locator('#nodes .node', { hasText: 'lead' });
  const kid = page.locator('#nodes .node', { hasText: 'kid' });
  const olds = ['old1', 'old2', 'old3', 'old4'].map((n) => page.locator('#nodes .node', { hasText: n }));
  for (const n of ['kid', 'old1', 'old2', 'old3', 'old4']) {
    await expect.poll(spawned(id, n)).toBeTruthy();
    await idleIs(id, spawned(id, n)()!);
  }
  for (const n of ['old1', 'old2', 'old3', 'old4']) await stopOld(page, spawned(id, n)()!);
  await expect(kid).not.toHaveClass(/gray/);
  for (const o of olds) await expect(o).toHaveClass(/gray/);
  await expect(lead.locator('.badge:not(.gray)')).toHaveText('+5'); // folded: one badge, the whole fan behind it
  await expect(lead.locator('.badge.gray:not(.more)')).toBeHidden(); // no gray controls on a folded node
  await expect(lead.locator('.badge.gray.more')).toBeHidden();
  await expect(page.locator('#coreBadge')).toHaveText('−'); // the idle lead group is still hideable: the minus renders, no count yet
  await expect(page.locator('#grayArcs')).toHaveAttribute('d', ''); // folded fan: no trail
  await lead.locator('.badge:not(.gray)').dispatchEvent('pointerdown'); // unfold: both arcs appear
  await expect(kid).not.toHaveClass(/folded/);
  // newest first: old4 stopped last, so the open pool pages old4, old3 and old2 before the day-old old1
  for (const o of [olds[3], olds[2], olds[1]]) {
    await expect(o).not.toHaveClass(/folded/); // the open pool shows the three newest stopped moons
    await expect(o.locator('.sub')).toHaveText(/^stopped · \d+m$/); // the gray label trades the model line for the age
  }
  await expect(olds[0]).toHaveClass(/folded/); // the oldest stays behind the remainder
  await expect(lead.locator('.badge.gray:not(.more)')).toHaveText('−'); // the open pool's minus, parked on the lead's own rim
  await expect(lead.locator('.badge.gray.more')).toHaveText('+1'); // the remainder at the arc's end, with the one still hidden
  const geo = await grayGeo(page);
  expect(geo.crossings).toBe(0); // no link crosses a node it does not touch
  expect(geo.labelHits).toBe(0); // no link runs under the core's own name
  expect(geo.capHits).toBe(0); // no link runs under its own node's caption
  expect(geo.nameHits).toBe(0); // every name fits inside its ring
  expect(geo.handles).toHaveLength(2);
  expect(Math.hypot(geo.nodes[0]!.x - geo.handles[0]!.x, geo.nodes[0]!.y - geo.handles[0]!.y)).toBeLessThan(100); // the rim minus sits on the lead's rim, not out at the arc
  expect(near(geo, 1)).toBeLessThan(165); // the remainder ends its own arc next to the last revealed moon, never parked far off
  expect(near(geo, 1)).toBeGreaterThan(40); // and clear of the moon itself
  const gap = (i: number, j: number) => Math.hypot(geo.moons[i]!.x - geo.moons[j]!.x, geo.moons[i]!.y - geo.moons[j]!.y);
  expect(Math.min(gap(0, 1), gap(1, 2), gap(0, 2))).toBeGreaterThan(100); // packed one GAP apart, not one blob
  expect(Math.max(gap(0, 1), gap(1, 2), gap(0, 2))).toBeLessThan(460); // one tight arc on one radius, not a scatter
  expect(geo.d).toContain(' A '); // the dotted trail is an arc along the moons' own radius
  expect(geo.off).toBeLessThan(0.02); // it threads the revealed moons' slots
  expect(geo.ends).toHaveLength(1);
  expect(Math.hypot(geo.ends[0]!.x - geo.handles[1]!.x, geo.ends[0]!.y - geo.handles[1]!.y)).toBeLessThan(2); // the remainder terminates the trail
  await lead.locator('.badge.gray.more').dispatchEvent('pointerdown'); // one click on the remainder: the next three out
  for (const o of olds) await expect(o).not.toHaveClass(/folded/); // the whole pool revealed
  await expect(lead.locator('.badge.gray.more')).toBeHidden(); // nothing remains: the remainder is gone
  await expect(lead.locator('.badge.gray:not(.more)')).toHaveText('−'); // the rim minus stays through any depth of the reveal
  await expect(page.locator('#grayArcs')).toHaveAttribute('d', / A /); // fully revealed: the trail ends at the last moon
  await lead.locator('.badge.gray:not(.more)').dispatchEvent('pointerdown'); // the rim minus closes the pool fully, whatever the depth
  for (const o of olds) await expect(o).toHaveClass(/folded/);
  const parked = lead.locator('.badge.gray:not(.more)');
  await expect(parked).toHaveText('+4'); // parked on the lead's own rim with the whole count
  expect(await parked.evaluate((g) => (g.children[0] as SVGCircleElement).getAttribute('cx'))).toBe('36'); // anchored to the node like the arbiter's own handle, never out at the arc
  expect(await parked.evaluate((g) => (g.children[0] as SVGCircleElement).getAttribute('cy'))).toBe('36');
  await expect(lead.locator('.badge.gray.more')).toBeHidden();
  await expect(page.locator('#grayArcs')).toHaveAttribute('d', ''); // closed pool: the trail is gone with the arc
  await lead.locator('.badge.gray:not(.more)').dispatchEvent('pointerdown'); // the parked +N reveals the newest three again
  for (const o of [olds[3], olds[2], olds[1]]) await expect(o).not.toHaveClass(/folded/);
  await expect(lead.locator('.badge.gray:not(.more)')).toHaveText('−');
  await expect(lead.locator('.badge.gray.more')).toHaveText('+1');
  await lead.locator('.badge:not(.gray)').dispatchEvent('pointerdown'); // folding the fan takes both gray controls with it
  for (const o of olds) await expect(o).toHaveClass(/folded/);
  await expect(lead.locator('.badge:not(.gray)')).toHaveText('+5');
  await expect(lead.locator('.badge.gray:not(.more)')).toBeHidden();
  await expect(lead.locator('.badge.gray.more')).toBeHidden();
  await expect(page.locator('#grayArcs')).toHaveAttribute('d', ''); // re-capped: the trail is gone with the arc
});

// Q7=B: "Hide idle agents" reaches every level. A busy lead keeps working, but its fresh idle moons fold
// into the cyan badge and its stopped ones behind its own parked gray handle; a stopped single folds
// into the core's gray count and a fresh-idle single into its cyan count. A hidden moon is back the
// moment it works again, and a fully clean fan shows no badge at all.
test('"Hide idle agents" folds a busy lead\'s idle moons into its badges, stopped singles into the core gray handle and fresh ones into its cyan count', async ({ page }) => {
  const name = uniq('hideall');
  const id = await createWs(page, name, { project: makeRepo() });
  await open(page, name);
  const spawnKid = (name: string) => `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name, task: `say ${name} done` })}`;
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'fixer', task: `${spawnKid('m1')}\n${spawnKid('m2')}\n${spawnKid('m3')}\nsleep 60000\nsay fixer done`, lead: true })}`);
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'stale', task: 'say stale done' })}`);
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'notes', task: 'say notes done' })}`);
  const fixer = page.locator('#nodes .node', { hasText: 'fixer' });
  const m1 = page.locator('#nodes .node', { hasText: 'm1' }), m2 = page.locator('#nodes .node', { hasText: 'm2' }), m3 = page.locator('#nodes .node', { hasText: 'm3' });
  const stale = page.locator('#nodes .node', { hasText: 'stale' }), notes = page.locator('#nodes .node', { hasText: 'notes' });
  for (const n of ['m1', 'm2', 'm3', 'stale', 'notes']) {
    await expect.poll(spawned(id, n)).toBeTruthy(); // the moons spawn from a concurrent session: gate each before its idle wait
    await idleIs(id, spawned(id, n)()!);
  }
  await expect(fixer).toHaveClass(/running/);
  await stopOld(page, spawned(id, 'm3')()!);
  await stopOld(page, spawned(id, 'stale')()!);
  await fixer.locator('.badge:not(.gray)').dispatchEvent('pointerdown'); // watch the fan, the complaint's scenario
  await expect(m1).not.toHaveClass(/folded/);
  await page.locator('#core').dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: 'Hide idle agents' }).click();
  for (const m of [m1, m2, m3, stale, notes]) await expect(m).toHaveClass(/folded/);
  await expect(fixer).not.toHaveClass(/folded/); // the busy lead stays with its badges
  await expect(fixer.locator('.badge:not(.gray)')).toHaveText('+2'); // the fresh idle moons fold into the cyan badge
  await expect(fixer.locator('.badge.gray:not(.more)')).toHaveText('+1'); // the stopped moon folds behind its lead's own parked handle: the count never loses it
  await expect(fixer.locator('.badge.gray.more')).toBeHidden(); // a closed pool carries no remainder
  await expect(page.locator('#coreGray')).toHaveText('+1'); // the stopped single into the core's gray count
  await expect(page.locator('#coreBadge')).toHaveText('+1'); // the fresh-idle single into the core's cyan count
  expect((await post(page, '/api/send', { ws: id, id: spawned(id, 'm1')()!, text: 'sleep 60000' })).ok()).toBe(true);
  await expect(m1).not.toHaveClass(/folded/); // a hidden moon is back the moment it works again
  await expect(fixer.locator('.badge:not(.gray)')).toHaveText('+1'); // the fresh-hidden count keeps its badge
  await expect(m2).toHaveClass(/folded/);
  expect((await post(page, '/api/send', { ws: id, id: spawned(id, 'm2')()!, text: 'sleep 60000' })).ok()).toBe(true);
  await expect(m2).not.toHaveClass(/folded/);
  await expect(fixer.locator('.badge:not(.gray)')).toBeHidden(); // a fully clean fan: nothing hidden, no idle moon, no badge at all
});

// The live regression, by badge: the cyan minus renders while only dimmed idle moons remain (idle
// past the 10-minute line, the gray-pool ink) on the lead and the core alike, the core's own the
// full-reach hide that also takes the dimmed gray moons; both leave once the action would be a no-op.
test('both cyan minuses stay over dimmed idle moons, and each takes them', async ({ page }) => {
  const name = uniq('dimidle');
  const id = await createWs(page, name, { project: makeRepo() });
  await open(page, name);
  const spawnKid = (n: string) => `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: n, task: `say ${n} done` })}`;
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'lead', task: `${spawnKid('dim1')}\n${spawnKid('dim2')}\nsleep 60000\nsay lead done`, lead: true })}`);
  const lead = page.locator('#nodes .node', { hasText: 'lead' });
  const dim = (n: string) => page.locator('#nodes .node', { hasText: n });
  for (const n of ['dim1', 'dim2']) {
    await expect.poll(spawned(id, n)).toBeTruthy();
    await idleIs(id, spawned(id, n)()!);
  }
  await expect(lead).toHaveClass(/running/);
  for (const n of ['dim1', 'dim2']) await idleOld(page, spawned(id, n)()!);
  await expect(dim('dim1')).toHaveClass(/gray/); // idle across the 10-minute line: dimmed, still hideable
  await lead.locator('.badge:not(.gray)').dispatchEvent('pointerdown'); // unfold: the dimmed moons sit on the gray arc
  for (const n of ['dim1', 'dim2']) {
    await expect(dim(n)).not.toHaveClass(/folded/);
    await expect(dim(n).locator('.sub')).toHaveText(/^idle · \d+m$/);
  }
  await expect(lead.locator('.badge:not(.gray)')).toHaveText('−'); // the regression: the lead minus renders over dimmed idle moons, nothing hidden yet
  await expect(page.locator('#coreBadge')).toHaveText('−'); // the core minus is full-reach too: the dimmed gray moons of a visible lead are takeable through it
  await page.locator('#core').dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: 'Hide idle agents' }).click();
  for (const n of ['dim1', 'dim2']) await expect(dim(n)).toHaveClass(/folded/);
  await expect(lead.locator('.badge:not(.gray)')).toBeHidden(); // nothing fresh hidden, nothing left to take: no badge
  await expect(lead.locator('.badge.gray:not(.more)')).toHaveText('+2'); // the dimmed moons fold behind their lead's own parked handle
  await expect(lead.locator('.badge.gray.more')).toBeHidden(); // a closed pool carries no remainder
  await expect(page.locator('#coreBadge')).toBeHidden(); // the action is a no-op now: no core badge
});

// The core's gray pool never joins the ring: it sits behind the core's gray handle until a click opens
// the gray tail with the three NEWEST stopped tops. The handle is its own two-state toggle, scoped to
// the pool: parked '+N' opens, the open '−' closes fully, it never touches the cyan side (the fold
// override, the agents hidden by hand), and the cyan plus never opens or closes the pool (the cyan
// minus hides like the menu, closing the pool as one more hidden thing). Live work keeps an agent
// out of the pool whatever the count.
test('the core gray handle toggles the gray tail of the newest three, strictly isolated from the cyan group', async ({ page }) => {
  const name = uniq('graytop');
  const id = await createWs(page, name, { project: makeRepo() });
  await open(page, name);
  for (const n of ['stale1', 'stale2', 'stale3', 'stale4']) await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: n, task: `say ${n} done` })}`);
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'fresh', task: 'say fresh done' })}`);
  for (const n of ['stale1', 'stale2', 'stale3', 'stale4', 'fresh']) {
    await expect.poll(spawned(id, n)).toBeTruthy();
    await idleIs(id, spawned(id, n)()!);
  }
  for (const n of ['stale1', 'stale2', 'stale3', 'stale4']) await stopOld(page, spawned(id, n)()!);
  const stale = (n: string) => page.locator('#nodes .node', { hasText: n });
  const fresh = stale('fresh');
  const handle = page.locator('#coreGray'), cyan = page.locator('#coreBadge');
  await expect(fresh).not.toHaveClass(/gray/);
  for (const n of ['stale1', 'stale2', 'stale3', 'stale4']) await expect(stale(n)).toHaveClass(/gray/);
  for (const n of ['stale1', 'stale2', 'stale3', 'stale4']) await expect(stale(n)).toHaveClass(/folded/); // the pool is closed: nothing on the ring
  await expect(handle).toHaveText('+4');
  // the closed handle parks on the core's rim, under the cyan badge: no line across the map
  const parked = await handle.evaluate((g) => { const c = g.children[0] as SVGCircleElement; return Math.hypot(+(c.getAttribute('cx') ?? 0), +(c.getAttribute('cy') ?? 0)); });
  expect(parked).toBeLessThan(160);
  await expect(cyan).toHaveText('−'); // zero fresh hidden, but the fresh idle top is still hideable: the minus affordance renders
  await expect(page.locator('#grayArcs')).toHaveAttribute('d', ''); // closed pool: no trail, the badge parked on the rim
  // a fresh agent hidden by hand lives in the cyan group, not the gray one (the +2 bug: one click must not open both)
  await fresh.dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: 'Hide', exact: true }).click();
  await expect(fresh).toHaveClass(/folded/);
  await expect(cyan).toHaveText('+1');
  await handle.dispatchEvent('click'); // the parked +N opens the arc with the three newest, the cyan group stays shut
  // newest first: stale4 stopped last, so the open pool pages stale4, stale3 and stale2 before stale1
  for (const n of ['stale2', 'stale3', 'stale4']) {
    await expect(stale(n)).not.toHaveClass(/folded/);
    await expect(stale(n).locator('.sub')).toHaveText(/^stopped · \d+m$/);
  }
  await expect(stale('stale1')).toHaveClass(/folded/); // the oldest waits behind the remainder
  await expect(handle).toHaveText('−'); // the open pool's rim minus, on the arbiter's rim at any depth
  await expect(page.locator('#coreGrayMore')).toHaveText('+1'); // the remainder at the arc's end, with the one still hidden
  await expect(fresh).toHaveClass(/folded/); // the cyan group is untouched by the gray click
  await expect(cyan).toHaveText('+1');
  // an arc, not a strip: the three sit on one radius, fanned out around the core
  const arc = await page.evaluate(() => [...document.querySelectorAll('#nodes .node.gray:not(.folded)')].map((n) => {
    const m = /translate\(([^,]+),\s*([^)]+)\)/.exec((n as HTMLElement).style.transform); // the authored target, not the mid-transition matrix
    return m ? { x: parseFloat(m[1]), y: parseFloat(m[2]) } : null;
  }).filter((p): p is { x: number, y: number } => p !== null));
  expect(arc.length).toBe(3);
  const angles = arc.map((p) => Math.atan2(p.y, p.x)).sort((a, b) => a - b);
  expect(angles[2] - angles[0]).toBeGreaterThan(0.2); // fanned out around the core, not one blob
  const pair = (i: number, j: number) => Math.hypot(arc[i].x - arc[j].x, arc[i].y - arc[j].y);
  expect(Math.min(pair(0, 1), pair(1, 2), pair(0, 2))).toBeGreaterThan(50); // spread apart
  // a flat strip is collinear: the fan around the core encloses a real triangle
  const area = Math.abs((arc[1].x - arc[0].x) * (arc[2].y - arc[0].y) - (arc[1].y - arc[0].y) * (arc[2].x - arc[0].x)) / 2;
  expect(area).toBeGreaterThan(1000);
  // faint dotted links to the core, not the bright dashed cyan
  const link = await page.evaluate(() => {
    const s = getComputedStyle(document.querySelector('#links .link.gray')!);
    return { dash: s.strokeDasharray, anim: s.animationName, op: s.opacity };
  });
  expect(parseFloat(link.dash)).toBe(1);
  expect(link.anim).toBe('none');
  expect(link.op).toBe('0.7');
  const geo = await grayGeo(page);
  expect(geo.crossings).toBe(0); // no link crosses a node it does not touch
  expect(geo.labelHits).toBe(0); // no link runs under the core's own name
  expect(geo.capHits).toBe(0); // no link runs under its own node's caption
  expect(geo.nameHits).toBe(0); // every name fits inside its ring
  expect(geo.handles).toHaveLength(2);
  expect(Math.hypot(geo.handles[0]!.x, geo.handles[0]!.y)).toBeLessThan(160); // the rim minus parked on the arbiter's rim, never out at the arc
  expect(near(geo, 1)).toBeLessThan(165); // the remainder takes the last slot of the tail, next to the last revealed top
  expect(near(geo, 1)).toBeGreaterThan(40);
  expect(Math.max(pair(0, 1), pair(1, 2), pair(0, 2))).toBeLessThan(460); // one tight arc on one radius, not a scatter
  // the dotted trail of the open tail: the pool's own gray ink, dotted, faint, still over the ink guard
  const ink = await page.evaluate(() => {
    const s = getComputedStyle(document.querySelector('#grayArcs')!);
    const parse = (c: string) => { const m = /rgba?\(([\d.]+), ([\d.]+), ([\d.]+)/.exec(c)!; return [+m[1]!, +m[2]!, +m[3]!] as const; };
    const lum = (v: readonly number[]) => { const f = (x: number) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(v[0]!) + 0.7152 * f(v[1]!) + 0.0722 * f(v[2]!); };
    const probe = document.createElementNS('http://www.w3.org/2000/svg', 'text');
    probe.style.fill = 'var(--gray-line)';
    document.body.append(probe);
    const token = getComputedStyle(probe).fill;
    probe.remove();
    const bg = parse(getComputedStyle(document.body).backgroundColor);
    const op = +s.opacity;
    const on = parse(token).map((x, i) => op * x + (1 - op) * bg[i]!); // the trail ink as it sits on the bg
    return { dash: s.strokeDasharray, cap: s.strokeLinecap, op, anim: s.animationName, filter: s.filter, stroke: s.stroke, token, ratio: (lum(on) + 0.05) / (lum(bg) + 0.05) };
  });
  expect(ink.stroke).toBe(ink.token); // the gray-line token, the pool's own ink
  expect(parseFloat(ink.dash)).toBe(1); // dotted like the gray links
  expect(ink.cap).toBe('round');
  expect(ink.op).toBeGreaterThanOrEqual(0.9); // faint, but the ink guard holds
  expect(ink.ratio).toBeGreaterThanOrEqual(3.4);
  expect(ink.anim).toBe('none'); // no animation
  expect(ink.filter).toBe('none'); // no glow
  expect(geo.d).toContain(' A '); // the trail is an arc along the tail's own radius
  expect(geo.off).toBeLessThan(0.02); // it threads the revealed tops' slots
  expect(geo.ends).toHaveLength(1);
  expect(Math.hypot(geo.ends[0]!.x - geo.handles[1]!.x, geo.ends[0]!.y - geo.handles[1]!.y)).toBeLessThan(2); // the remainder terminates the trail
  await cyan.dispatchEvent('click'); // the cyan click shows only its own group, the gray tail keeps its open state
  await expect(fresh).not.toHaveClass(/folded/);
  for (const n of ['stale2', 'stale3', 'stale4']) await expect(stale(n)).not.toHaveClass(/folded/);
  await expect(handle).toHaveText('−');
  await expect(cyan).toHaveText('−'); // the fresh top is back and idle: the cyan minus, its own group
  await handle.dispatchEvent('click'); // the open minus closes the pool fully: zero gray nodes, the whole count parked again
  for (const n of ['stale1', 'stale2', 'stale3', 'stale4']) await expect(stale(n)).toHaveClass(/folded/);
  await expect(handle).toHaveText('+4'); // the closed handle parks on the rim with the whole count
  await expect(page.locator('#coreGrayMore')).toBeHidden(); // closed: no remainder, the rim badge alone
  expect(await handle.evaluate((g) => { const c = g.children[0] as SVGCircleElement; return Math.hypot(+(c.getAttribute('cx') ?? 0), +(c.getAttribute('cy') ?? 0)); })).toBeLessThan(160);
  await expect(page.locator('#grayArcs')).toHaveAttribute('d', ''); // closed pool: the trail is gone with the tail
  // the live complaint: after Hide idle everything folds, and a cyan click brings back only the recent idles
  await page.locator('#core').dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: 'Hide idle agents' }).click();
  for (const n of ['stale1', 'stale2', 'stale3', 'stale4']) await expect(stale(n)).toHaveClass(/folded/); // the menu closes the pool, the whole stopped generation at once
  await expect(fresh).toHaveClass(/folded/); // and hand-hides the fresh idle top
  await expect(handle).toHaveText('+4'); // parked on the rim and alive: the menu never empties its pool
  await expect(page.locator('#grayArcs')).toHaveAttribute('d', '');
  await expect(cyan).toHaveText('+1');
  await cyan.dispatchEvent('click'); // only the cyan group comes back, the grays stay behind their own handle
  await expect(fresh).not.toHaveClass(/folded/);
  for (const n of ['stale1', 'stale2', 'stale3', 'stale4']) await expect(stale(n)).toHaveClass(/folded/);
  await handle.dispatchEvent('click'); // the parked handle still answers after the menu hide: three newest out
  for (const n of ['stale2', 'stale3', 'stale4']) await expect(stale(n)).not.toHaveClass(/folded/);
  expect((await post(page, '/api/send', { ws: id, id: spawned(id, 'stale4')()!, text: 'say again' })).ok()).toBe(true);
  await expect(stale('stale4')).not.toHaveClass(/folded/); // live work shows the agent and takes it out of the pool
  await expect(stale('stale4')).not.toHaveClass(/gray/);
});

// The live complaint: with a big pool (~192 stopped tops) the rim-parked +N badge went dead, and it
// seemed to depend on the cyan badge. The parked handle must answer a REAL mouse click (the actual
// hit path, not a dispatched event) in every cyan state - badge absent, minus, plus, after Hide
// idle agents, after Show all agents - because no cyan state may ever gate the gray side. The 192
// tops go straight through the UI event handlers (the server path would pay for 192 sessions),
// their `at` staggering the ages so the pool pages newest first: g191 stopped 12 minutes ago, g000
// over three hours.
test('the parked core gray handle answers a real mouse click in every cyan state, paging the big pool newest first', async ({ page }) => {
  test.setTimeout(90_000);
  const name = uniq('bigpool');
  const id = await createWs(page, name, { project: makeRepo() });
  await open(page, name);
  await page.evaluate((n) => {
    for (let i = 0; i < n; i++) (window as any).handlers.spawned({ agent: { id: `g${String(i).padStart(3, '0')}`, name: `g${String(i).padStart(3, '0')}`, status: 'stopped' }, at: Date.now() - (11 + n - i) * 60_000 });
  }, 192);
  const handle = page.locator('#coreGray'), cyan = page.locator('#coreBadge');
  const gray = (i: number) => page.locator('#nodes .node', { hasText: `g${String(i).padStart(3, '0')}` });
  const newest = [189, 190, 191];
  // a real click at the circle's centre: pointer-events, z-order and the whole hit path are under test
  const realClick = async (sel: string) => {
    const c = await page.evaluate((s) => { const r = (document.querySelector(s) as Element).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, sel);
    await page.mouse.click(c.x, c.y);
  };
  const opened = async () => {
    for (const i of newest) await expect(gray(i)).not.toHaveClass(/folded/); // the three newest by `since`, never the hours-old front
    for (const i of [0, 1, 2, 188]) await expect(gray(i)).toHaveClass(/folded/);
    await expect(handle).toHaveText('−');
    await expect(page.locator('#coreGrayMore')).toHaveText('+189'); // the remainder at the tail's end, with the whole rest
  };
  const closed = async () => {
    for (const i of [0, 1, 2, 188, ...newest]) await expect(gray(i)).toHaveClass(/folded/);
    await expect(handle).toHaveText('+192');
    await expect(page.locator('#coreGrayMore')).toBeHidden(); // closed: the rim badge alone, no remainder
    await expect(page.locator('#grayArcs')).toHaveAttribute('d', '');
  };

  // no fresh agent at all: the cyan badge is absent, the parked +192 must still answer
  await expect(cyan).toBeHidden();
  await realClick('#coreGray circle');
  await opened();
  await expect(cyan).toHaveText('−'); // the open gray tail alone lights the cyan minus: the full-reach hide would close the pool
  await realClick('#coreGrayMore circle'); // the remainder pages the big pool: the next three newest out
  for (const i of [186, 187, 188, ...newest]) await expect(gray(i)).not.toHaveClass(/folded/);
  await expect(gray(185)).toHaveClass(/folded/);
  await expect(handle).toHaveText('−'); // the rim minus stays on the arbiter's rim through any depth of the reveal
  await expect(page.locator('#coreGrayMore')).toHaveText('+186');
  await realClick('#coreGray circle'); // the rim minus closes the pool fully from any depth
  await closed();

  // a fresh idle top on the ring: the cyan minus state
  await page.evaluate(() => (window as any).handlers.spawned({ agent: { id: 'fidle', name: 'fidle', status: 'idle' }, at: Date.now() }));
  const fidle = page.locator('#nodes .node', { hasText: 'fidle' });
  await expect(cyan).toHaveText('−');
  await realClick('#coreGray circle');
  await opened();
  await expect(cyan).toHaveText('−'); // the gray click never touches the cyan group
  await realClick('#coreBadge circle'); // the cyan minus is the full-reach hide: it takes the fresh idle top and closes the open pool
  await expect(fidle).toHaveClass(/folded/);
  await closed(); // the pool closed through the cyan click, the same action as the menu's Hide idle agents
  await expect(cyan).toHaveText('+1');
  await realClick('#coreBadge circle'); // the plus shows the fresh top again, the pool keeps its closed state
  await expect(fidle).not.toHaveClass(/folded/);
  await closed();

  // the fresh top hidden by hand: the cyan plus state
  await fidle.dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: 'Hide', exact: true }).click();
  await expect(fidle).toHaveClass(/folded/);
  await expect(cyan).toHaveText('+1');
  await realClick('#coreGray circle');
  await opened();
  await expect(cyan).toHaveText('+1'); // isolation both ways
  await realClick('#coreGray circle');
  await closed();

  // after Show all (the cyan click): the fresh group returns, the pool keeps its closed state
  await realClick('#coreBadge circle');
  await expect(fidle).not.toHaveClass(/folded/);
  await closed(); // closed stays closed through the cyan click
  // after Hide idle agents (the complaint's collapsed state): the pool closes, its handle stays alive
  await page.locator('#core').dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: 'Hide idle agents' }).click();
  await expect(fidle).toHaveClass(/folded/);
  await closed();
  await expect(cyan).toHaveText('+1');
  await realClick('#coreGray circle'); // the dead click of the live complaint, alive now
  await opened();
  await expect(cyan).toHaveText('+1');
  await realClick('#coreBadge circle'); // Show all: the gray tail keeps its open state
  await expect(fidle).not.toHaveClass(/folded/);
  await opened(); // open stays open through the cyan click
  await realClick('#coreGray circle');
  await closed();
  // the menu's Show all agents: the fresh group returns, the closed pool untouched
  await fidle.dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: 'Hide', exact: true }).click();
  await expect(cyan).toHaveText('+1');
  await page.locator('#core').dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: 'Show all agents' }).click();
  await expect(fidle).not.toHaveClass(/folded/);
  await closed(); // closed stays closed: neither cyan path ever opens the pool
  await realClick('#coreGray circle');
  await opened();
});

// The lockout of the live complaint: gray agents hand-hidden under the old build (the node menu's
// Hide on a gray top) never came back, and the whole pool hand-hidden left a dead rim. Now the gray
// side owns every hide of its own: the menu's Hide on a gray top closes its pool (no hand entry, the
// handle keeps the whole count and answers again), a pool click clears any hand entry an old build
// did write (the partition test below), and the cyan minus stays the one full-reach hide: with the
// pool open it takes the fresh idles and closes the pool, and the cyan plus after that brings back
// the fresh group alone, the pool keeping its closed state.
test('a gray top\'s Hide closes its pool and never locks out, and the cyan minus hides the fresh idles and closes the open pool', async ({ page }) => {
  const name = uniq('locked');
  const id = await createWs(page, name, { project: makeRepo() });
  await open(page, name);
  for (const n of ['g1', 'g2', 'g3', 'ft']) await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: n, task: `say ${n} done` })}`);
  for (const n of ['g1', 'g2', 'g3', 'ft']) {
    await expect.poll(spawned(id, n)).toBeTruthy();
    await idleIs(id, spawned(id, n)()!);
  }
  for (const n of ['g1', 'g2', 'g3']) await stopOld(page, spawned(id, n)()!);
  const gray = (n: string) => page.locator('#nodes .node', { hasText: n });
  const ft = gray('ft');
  const store = () => page.evaluate((k) => Object.keys(JSON.parse(localStorage.getItem(k) ?? '{}')), `jarvis.hidden.${id}`);
  await expect(ft).not.toHaveClass(/folded/); // the fresh top stays out on the ring
  await expect(page.locator('#coreGray')).toHaveText('+3'); // the closed pool behind its parked handle
  await page.locator('#coreGray').dispatchEvent('click'); // open the tail: the grays come out
  for (const n of ['g1', 'g2', 'g3']) await expect(gray(n)).not.toHaveClass(/folded/);
  for (const n of ['g1', 'g2', 'g3']) {
    await gray(n).dispatchEvent('contextmenu');
    await page.getByRole('menuitem', { name: 'Hide', exact: true }).click(); // a gray top's Hide closes its pool, the gray side's own hide verb: no hand entry
    for (const g of ['g1', 'g2', 'g3']) await expect(gray(g)).toHaveClass(/folded/); // the closed pool holds the whole tail
  }
  expect(await store()).toEqual([]); // no gray entry written, the fresh group untouched
  await expect(page.locator('#coreGray')).toHaveText('+3'); // parked with the whole count: never the locked-out dead rim
  await page.locator('#coreGray').dispatchEvent('click'); // the parked handle still answers: the pool reveals again
  for (const n of ['g1', 'g2', 'g3']) await expect(gray(n)).not.toHaveClass(/folded/);
  await expect(page.locator('#coreGray')).toHaveText('−');
  await page.locator('#coreGray').dispatchEvent('click'); // close again: the cyan minus below finds the pool open
  for (const n of ['g1', 'g2', 'g3']) await expect(gray(n)).toHaveClass(/folded/);
  await expect(page.locator('#coreGray')).toHaveText('+3'); // the full pool back in the parked count, revealable again
  // the cyan minus is the full-reach hide: with the pool open it hides the fresh idles and closes the pool
  await expect(page.locator('#coreBadge')).toHaveText('−'); // the fresh idle top is takeable
  await page.locator('#coreGray').dispatchEvent('click'); // open the pool, the minus's gray half of the action
  for (const n of ['g1', 'g2', 'g3']) await expect(gray(n)).not.toHaveClass(/folded/);
  await expect(page.locator('#coreBadge')).toHaveText('−'); // the open pool alone keeps the minus alive
  await page.locator('#coreBadge').dispatchEvent('click'); // one cyan click: fresh idles hidden and the pool closed
  await expect(ft).toHaveClass(/folded/);
  for (const n of ['g1', 'g2', 'g3']) await expect(gray(n)).toHaveClass(/folded/);
  await expect(page.locator('#coreGray')).toHaveText('+3'); // parked with the whole count
  await expect(page.locator('#coreBadge')).toHaveText('+1'); // the fresh top in the cyan count
  // the cyan plus brings back the fresh group alone: the pool keeps its closed state
  await page.locator('#coreBadge').dispatchEvent('click');
  await expect(ft).not.toHaveClass(/folded/);
  for (const n of ['g1', 'g2', 'g3']) await expect(gray(n)).toHaveClass(/folded/);
  await expect(page.locator('#coreGray')).toHaveText('+3');
  expect(await store()).toEqual([]); // no gray entry was ever written, nothing locked out
});

// The live complaint, a lead's own counters: a folded lead's +4 lost a child on expand (a gray moon
// with a hand entry an old build wrote sat outside every count, the cyan badge counting fresh hides
// only and the gray pool refusing hand entries), and the open fan's cyan +1 folded the whole fan
// instead of revealing its moons. The partition must be whole: every child is revealed or behind
// exactly one counter, and each counter's click reveals its own subset alone.
test('a lead\'s counters partition its children, and each click reveals its own subset', async ({ page }) => {
  const name = uniq('mooncount');
  const id = await createWs(page, name, { project: makeRepo() });
  await open(page, name);
  const spawnKid = (n: string) => `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: n, task: `say ${n} done` })}`;
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'lead', task: `${spawnKid('work')}\n${spawnKid('shy')}\n${spawnKid('old1')}\n${spawnKid('old2')}\nsay lead done`, lead: true })}`);
  for (const n of ['work', 'shy', 'old1', 'old2']) {
    await expect.poll(spawned(id, n)).toBeTruthy();
    await idleIs(id, spawned(id, n)()!);
  }
  const node = (n: string) => page.locator('#nodes .node', { hasText: n });
  const lead = node('lead');
  const store = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}'), `jarvis.hidden.${id}`);
  await node('shy').dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: 'Hide', exact: true }).click(); // a fresh moon hidden by hand: the cyan side's own
  // old2 carries a hand entry an old build wrote on a gray moon, the complaint's vanished agent
  await page.addInitScript(([k, old2]) => { const v = JSON.parse(localStorage.getItem(k) ?? '{}'); v[old2] = Date.now(); localStorage.setItem(k, JSON.stringify(v)); }, [`jarvis.hidden.${id}`, spawned(id, 'old2')()!]);
  await open(page, name); // reload: the entry rides the hand store through the replay
  await expect(page.locator('#log .report').first()).toBeAttached(); // the replay is through
  await stopOld(page, spawned(id, 'old1')()!);
  await stopOld(page, spawned(id, 'old2')()!);
  for (const n of ['work', 'shy', 'old1', 'old2']) await expect(node(n)).toHaveClass(/folded/); // the idle lead auto-folds its fan
  await expect(lead.locator('.badge:not(.gray)')).toHaveText('+4'); // folded: one badge, the whole fan behind it
  await lead.locator('.badge:not(.gray)').dispatchEvent('pointerdown'); // expand
  await expect(node('work')).not.toHaveClass(/folded/); // the fresh moon takes the bright arc
  await expect(node('shy')).toHaveClass(/folded/); // shy waits behind the cyan count
  await expect(lead.locator('.badge:not(.gray)')).toHaveText('+1');
  for (const n of ['old1', 'old2']) await expect(node(n)).not.toHaveClass(/folded/); // the open pool pages both grays out, old2's hand entry included
  await lead.locator('.badge.gray:not(.more)').dispatchEvent('pointerdown'); // the rim minus closes the pool: the complaint's collapsed state
  for (const n of ['old1', 'old2']) await expect(node(n)).toHaveClass(/folded/);
  await expect(lead.locator('.badge.gray:not(.more)')).toHaveText('+2'); // both grays behind the gray count: the partition never loses old2
  await expect(lead.locator('.badge.gray.more')).toBeHidden();
  // the partition is whole: one moon revealed, one behind the cyan count, two behind the gray count, four in all
  await lead.locator('.badge:not(.gray)').dispatchEvent('pointerdown'); // the cyan +1 reveals its own subset, never folds the fan
  await expect(node('shy')).not.toHaveClass(/folded/);
  await expect(node('work')).not.toHaveClass(/folded/); // the fan stays open, nothing hides again
  await expect(lead.locator('.badge:not(.gray)')).toHaveText('−'); // the polarity flip: everything the plus counted is shown, the badge is a fold control again
  expect(Object.keys(await store())).toEqual([spawned(id, 'old2')()!]); // the cyan click leaves the gray side's old entry alone
  await expect(lead.locator('.badge.gray:not(.more)')).toHaveText('+2'); // the gray count untouched by the cyan click
  await lead.locator('.badge.gray:not(.more)').dispatchEvent('pointerdown'); // the gray +2 reveals its own subset and clears the old entry
  for (const n of ['old1', 'old2']) await expect(node(n)).not.toHaveClass(/folded/);
  expect(await store()).toEqual({}); // the pool's opening click takes its grays back from the old hand entries
  await expect(lead.locator('.badge.gray:not(.more)')).toHaveText('−');
});

// The core's cyan minus promises a hide, and its click keeps the promise: a fresh moon hidden by hand
// is its lead's own +N business, so its entry may never turn the core's minus into a reveal. The
// minus hides the idles it names, the moon stays behind its lead's badge, and the lead's own plus
// brings its moons back.
test('the core minus with a fresh moon hidden by hand hides the idles and never reveals the moon', async ({ page }) => {
  const name = uniq('moonhide');
  const id = await createWs(page, name, { project: makeRepo() });
  await open(page, name);
  const spawnKid = (n: string) => `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: n, task: `say ${n} done` })}`;
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'fixer', task: `${spawnKid('m1')}\n${spawnKid('m2')}\nsleep 60000\nsay fixer done`, lead: true })}`);
  const fixer = page.locator('#nodes .node', { hasText: 'fixer' });
  const m1 = page.locator('#nodes .node', { hasText: 'm1' }), m2 = page.locator('#nodes .node', { hasText: 'm2' });
  for (const n of ['m1', 'm2']) {
    await expect.poll(spawned(id, n)).toBeTruthy();
    await idleIs(id, spawned(id, n)()!);
  }
  await expect(fixer).toHaveClass(/running/);
  await fixer.locator('.badge:not(.gray)').dispatchEvent('pointerdown'); // unfold: both moons on the bright arc
  await expect(m1).not.toHaveClass(/folded/);
  await m1.dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: 'Hide', exact: true }).click(); // a fresh moon hidden by hand: its lead's business, not the core's
  await expect(m1).toHaveClass(/folded/);
  await expect(page.locator('#coreBadge')).toHaveText('−'); // no fresh top hidden, the idle moon still takeable: the minus renders
  await page.locator('#coreBadge').dispatchEvent('click'); // the minus click: a hide, never the reveal of the moon's entry
  await expect(m1).toHaveClass(/folded/); // the moon's entry survives the core click
  await expect(m2).toHaveClass(/folded/); // the minus takes the other idle moon
  await expect(fixer).not.toHaveClass(/folded/); // the busy lead stays
  await expect(fixer.locator('.badge:not(.gray)')).toHaveText('+2'); // both moons behind their lead's own count
  await expect(page.locator('#coreBadge')).toBeHidden(); // nothing left to take: no core badge
  const store = () => page.evaluate((k) => Object.keys(JSON.parse(localStorage.getItem(k) ?? '{}')).sort(), `jarvis.hidden.${id}`);
  expect(await store()).toEqual([spawned(id, 'm1')()!, spawned(id, 'm2')()!].sort());
  await fixer.locator('.badge:not(.gray)').dispatchEvent('pointerdown'); // the lead's own +2 reveals exactly its moons
  await expect(m1).not.toHaveClass(/folded/);
  await expect(m2).not.toHaveClass(/folded/);
  await expect(fixer.locator('.badge:not(.gray)')).toHaveText('−'); // the polarity flip: its own set fully shown
  await expect(page.locator('#coreBadge')).toHaveText('−'); // the moons takeable again: the core's own minus is back
  expect(await store()).toEqual([]);
});

// The parked +N on the core's rim counts what a click would actually reveal: the selected gray top is
// the chat's carve-out and stays visible with the pool closed, so it never rides the count, and the
// click brings out exactly the rest.
test('the core gray parked count leaves the selected gray top out and reveals exactly what it counted', async ({ page }) => {
  const name = uniq('parkcount');
  const id = await createWs(page, name, { project: makeRepo() });
  await open(page, name);
  for (const n of ['g1', 'g2', 'g3', 'ft']) await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: n, task: `say ${n} done` })}`);
  for (const n of ['g1', 'g2', 'g3', 'ft']) {
    await expect.poll(spawned(id, n)).toBeTruthy();
    await idleIs(id, spawned(id, n)()!);
  }
  for (const n of ['g1', 'g2', 'g3']) await stopOld(page, spawned(id, n)()!);
  const node = (n: string) => page.locator('#nodes .node', { hasText: n });
  const handle = page.locator('#coreGray');
  for (const n of ['g1', 'g2', 'g3']) await expect(node(n)).toHaveClass(/folded/); // the pool is closed
  await expect(handle).toHaveText('+3'); // the whole pool parked while the chat is on Jarvis
  await handle.dispatchEvent('click'); // open the tail
  for (const n of ['g1', 'g2', 'g3']) await expect(node(n)).not.toHaveClass(/folded/);
  await expect(handle).toHaveText('−');
  await page.evaluate((k) => (window as any).select(k), spawned(id, 'g2')()!); // the chat opens on a gray top
  await handle.dispatchEvent('click'); // close: the carve-out keeps the selected top on the ring
  await expect(node('g2')).not.toHaveClass(/folded/); // the selected top stays visible with the pool closed
  for (const n of ['g1', 'g3']) await expect(node(n)).toHaveClass(/folded/);
  await expect(handle).toHaveText('+2'); // the parked count leaves the visible carve-out out
  await handle.dispatchEvent('click'); // the +2 opens the pool with exactly the two it counted
  for (const n of ['g1', 'g2', 'g3']) await expect(node(n)).not.toHaveClass(/folded/);
  await expect(handle).toHaveText('−');
  await expect(page.locator('#coreGrayMore')).toBeHidden(); // nothing remains: no remainder badge
});

// The carve-out's other half: the parent of the selected agent stays visible with the core pool
// closed and out of its parked count, and with the pool's whole content carved out the badge counts
// zero and renders nothing, honestly gone until the chat leaves the agent.
test('the parked count excludes the parent of the selected agent and renders nothing at zero', async ({ page }) => {
  const name = uniq('parkzero');
  const id = await createWs(page, name, { project: makeRepo() });
  await open(page, name);
  const spawnKid = (n: string) => `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: n, task: `say ${n} done` })}`;
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'pg', task: `${spawnKid('pk')}\nsay pg done`, lead: true })}`);
  await expect.poll(spawned(id, 'pk')).toBeTruthy();
  await idleIs(id, spawned(id, 'pk')()!);
  await stopOld(page, spawned(id, 'pk')()!);
  await stopOld(page, spawned(id, 'pg')()!); // the lead and its moon both cross: one gray top with one gray moon
  const pg = page.locator('#nodes .node', { hasText: 'pg' }), pk = page.locator('#nodes .node', { hasText: 'pk' });
  const handle = page.locator('#coreGray');
  await expect(pg).toHaveClass(/folded/); // the closed pool holds the whole one-gray pool
  await expect(handle).toHaveText('+1');
  await handle.dispatchEvent('click'); // open the tail: the gray top comes out
  await expect(pg).not.toHaveClass(/folded/);
  await pg.locator('.badge:not(.gray)').dispatchEvent('pointerdown'); // the folded fan expands: the gray moon pages out too
  await expect(pk).not.toHaveClass(/folded/);
  await page.evaluate((k) => (window as any).select(k), spawned(id, 'pk')()!); // the chat opens on the moon
  await handle.dispatchEvent('click'); // close: the parent carve-out keeps the lead on the ring
  await expect(pg).not.toHaveClass(/folded/); // the selected agent's parent stays visible
  await expect(pk).not.toHaveClass(/folded/);
  await expect(handle).toBeHidden(); // the parked count would be zero: the badge renders nothing
  await page.evaluate(() => (window as any).select('arbiter'));
  await pg.locator('.badge:not(.gray)').dispatchEvent('pointerdown'); // fold the fan: a layout with no carve-outs
  await expect(pg).toHaveClass(/folded/); // the chat back on Jarvis: the pool holds its whole content again
  await expect(pk).toHaveClass(/folded/);
  await expect(handle).toHaveText('+1');
});

// The 30 s pass is the one fold path without a click behind it, and it owes the open chat the same
// fallback as every explicit fold op: a fresh moon whose chat is open crosses the 10-minute line with
// its pool closed, the pass folds it, and the chat falls back to Jarvis instead of hanging on a
// hidden node. Fake timers drive the pass itself; the moon's `since` sits just short of the line, so
// the crossing happens inside the fast-forwarded time.
test('the 30 s gray pass folds a crossing moon with its pool closed and falls back to Jarvis\'s chat', async ({ page }) => {
  await page.clock.install();
  const name = uniq('graypass');
  const id = await createWs(page, name, { project: makeRepo() });
  await open(page, name);
  const spawnKid = (n: string) => `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: n, task: `say ${n} done` })}`;
  await say(page, id, `tool mcp__jarvis__spawn_agent ${JSON.stringify({ name: 'keeper', task: `${spawnKid('cross')}\n${spawnKid('gone')}\nsleep 60000\nsay keeper done`, lead: true })}`);
  for (const n of ['cross', 'gone']) {
    await expect.poll(spawned(id, n)).toBeTruthy();
    await idleIs(id, spawned(id, n)()!);
  }
  const keeper = page.locator('#nodes .node', { hasText: 'keeper' });
  const cross = page.locator('#nodes .node', { hasText: 'cross' }), gone = page.locator('#nodes .node', { hasText: 'gone' });
  await expect(keeper).toHaveClass(/running/);
  await stopOld(page, spawned(id, 'gone')()!);
  await page.evaluate((k) => { // the moon idles 9.5 minutes ago: fresh now, across the line inside the fast-forwarded time. The busy flip is only the injection vehicle, so it runs before the fan's own expand: a busy turn would drop the fan's override again.
    const old = Date.now() - 9.5 * 60_000;
    (window as any).handlers.status({ agentId: k, status: 'running', at: old });
    (window as any).handlers.status({ agentId: k, status: 'idle', at: old });
  }, spawned(id, 'cross')()!);
  await keeper.locator('.badge:not(.gray)').dispatchEvent('pointerdown'); // unfold: cross fresh on the bright arc, gone on the open gray one
  await expect(cross).not.toHaveClass(/folded/); // still fresh: the moon stays on the bright arc
  await expect(gone).not.toHaveClass(/folded/);
  await keeper.locator('.badge.gray:not(.more)').dispatchEvent('pointerdown'); // the rim minus closes the pool
  await expect(gone).toHaveClass(/folded/);
  await expect(keeper.locator('.badge.gray:not(.more)')).toHaveText('+1');
  await page.evaluate((k) => (window as any).select(k), spawned(id, 'cross')()!); // the chat opens on the crossing moon
  await page.clock.fastForward(90_000); // the 30 s pass runs inside the fast-forwarded time
  await expect(cross).toHaveClass(/folded/); // the pass folded the crossed moon behind its closed pool
  await expect(cross).not.toHaveClass(/selected/);
  expect(await page.evaluate(() => (window as any).selected)).toBe('arbiter'); // the chat fell back to Jarvis
  await expect(gone).toHaveClass(/folded/);
  await expect(keeper).not.toHaveClass(/folded/);
  await expect(keeper.locator('.badge.gray:not(.more)')).toHaveText('+2'); // both grays behind their lead's parked handle, the crossed moon included
});
