import { test, expect, createWs, open, uniq, say, post, events } from '../helpers.ts';

// The Q40-A caption: line 1 the model line (model · effort · context %), line 2 the status word alone in
// the state's ink, the mono act line gone from the rest state. The Q41-D auto-peek on top: stream or tool
// activity fades the tail in under the status word, it fades out by itself ~4 s later, and an idle or
// stopped moon never shows one.

const CYAN = 'rgb(79, 216, 255)'; // --cyan, the running ink
const LABEL = 'rgb(138, 163, 181)'; // --label, the readable gray idle and stopped take

test('two caption lines: the model line, then the status word in the state ink, no act line at rest', async ({ page }) => {
  const name = uniq('capline');
  const ws = await createWs(page, name);
  await open(page, name);
  await say(page, ws, 'tool mcp__jarvis__spawn_agent {"name":"capline","task":"say hi"}');
  const node = page.locator('#nodes .node', { hasText: 'capline' });
  await expect(node.locator('.st')).toHaveText('idle');
  await expect(node.locator('.sub')).toHaveText(/^.* · \d+%$/); // today's caption minus the status word
  // the two rest lines sit where the caption always sat, the tail line one step lower, hidden at rest
  await expect(node.locator('.sub')).toHaveAttribute('y', '72');
  await expect(node.locator('.st')).toHaveAttribute('y', '88');
  await expect(node.locator('.act')).toHaveAttribute('y', '104');
  await expect(node.locator('.act')).toHaveCSS('opacity', '0');
  await expect(node.locator('.st')).toHaveCSS('fill', LABEL); // idle: the label gray, never the sub-3:1 idle ink
  const agentId = events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'capline').agent.id;
  // running: the word and its ink switch, line 1 keeps the model facts
  expect((await post(page, '/api/send', { ws, id: agentId, text: 'sleep 5000\nsay done' })).ok()).toBe(true);
  await expect(node.locator('.st')).toHaveText('running');
  await expect(node.locator('.st')).toHaveCSS('fill', CYAN);
  await expect(node.locator('.act')).toHaveCSS('opacity', '0'); // a quiet running moon is still two lines
  // stopped: the word stays readable, the label gray again
  expect((await post(page, '/api/stop', { ws, id: agentId })).ok()).toBe(true);
  await expect(node.locator('.st')).toHaveText('stopped');
  await expect(node.locator('.st')).toHaveCSS('fill', LABEL);
});

test('the auto-peek: the tail fades in on stream activity, expires by itself, a tool action restarts it', async ({ page }) => {
  const name = uniq('cappeek');
  const ws = await createWs(page, name);
  await open(page, name);
  await say(page, ws, 'tool mcp__jarvis__spawn_agent {"name":"cappeek","task":"say hi"}');
  const node = page.locator('#nodes .node', { hasText: 'cappeek' });
  await expect(node.locator('.st')).toHaveText('idle');
  const agentId = events(ws).find((e) => e.type === 'spawned' && e.agent.name === 'cappeek').agent.id;
  const act = node.locator('.act');
  // the streamed tail peeks under the status word while the stream runs, and the status word stays put
  expect((await post(page, '/api/send', { ws, id: agentId, text: 'option includePartialMessages\npace 250\nsay one two three four five\nsleep 7000\nsay done' })).ok()).toBe(true);
  await expect(act).toHaveClass(/\bpeek\b/);
  await expect(act).toHaveText(/^…/);
  await expect(act).toHaveCSS('opacity', '1');
  await expect(node.locator('.st')).toHaveText('running');
  // the stream went quiet but the turn still runs: the peek expires on its own, back to two lines
  await expect(act).not.toHaveClass(/\bpeek\b/, { timeout: 8000 });
  await expect(act).toHaveCSS('opacity', '0');
  await expect(node.locator('.st')).toHaveText('running');
  // the turn ends and the moon goes idle: no tail ever
  await expect(node.locator('.st')).toHaveText('idle', { timeout: 8000 });
  await expect(act).not.toHaveClass(/\bpeek\b/);
  // a new tool action restarts the peek immediately, with the tool name in the tail slot, held by a sleep
  expect((await post(page, '/api/send', { ws, id: agentId, text: 'bash echo hi\nsleep 4000\nsay done' })).ok()).toBe(true);
  await expect(act).toHaveClass(/\bpeek\b/);
  await expect(act).toHaveText('Bash');
  await expect(node.locator('.st')).toHaveText('running'); // the status word stays while the tail peeks
  // this turn ends too: idle, the two-line rest is all the moon keeps
  await expect(node.locator('.st')).toHaveText('idle', { timeout: 8000 });
  await expect(act).not.toHaveClass(/\bpeek\b/);
  await expect(act).toHaveCSS('opacity', '0');
});
