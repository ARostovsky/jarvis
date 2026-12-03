// Pure pieces of the open items wiring: switch, prompt text with its gating, the reset seed lines. No SDK, no state. The line format and the (you) rule live in notes-layout.ts (OPEN_ITEMS_FORMAT); this adds only what the panel changes.
export const openItemsOn = () => process.env.JARVIS_OPEN_ITEMS !== '0';

// One evidence rule for the open items rules, the reset seed and (in wording) ARBITER_PROMPT.
export const CLOSE_EVIDENCE = 'Close an item only on evidence already present in an agent report of this goal (VERDICT: verified naming its check) or from a check an agent was delegated; never run the check yourself.';

export const OPEN_ITEMS_RULES = `Your open-items.md also feeds the "Open items" panel pinned above this chat. The panel is read-only for the user: it only shows the file, so an item kept only in status.md, the journal or chat never shows there. In the same turn that you name a next step, wait on an agent's result, or need the user to do or decide something, add it to open-items.md; do not wait until the user asks. The user marks something done by telling you in chat; then you edit the file (single-line edits, re-read it right before each edit). Write [x] only with evidence. ${CLOSE_EVIDENCE} The panel shows parked [~] items too, so do not list them in chat unless they block the goal or the user asks.
Upkeep: on every "[agent … finished" message with VERDICT: verified (and a body that agrees; except reports with a [pipeline] line, there only when the pipeline ends), and when a pipeline ends, re-read open-items.md first. Close an item as '- [x] <text> verified <date>: <check named in the agent report>' only when the report's subject clearly is that item's work: the same branch name, PR, ticket or run id, or the same task title as the item names. A shared keyword is no match; if unsure keep '[ ]'. A pipeline that ends is no evidence by itself: close an item only for a report that names its check and the item. Merge duplicate items, and look for a similar item before you add a new one. On partial or failed, or when the report names no check, the item stays '[ ]'. Do not prune [x] lines except by the goal-done rule.`;

// The arbiter's open items paragraph: only with the switch on and a notes folder (the file lives there).
export const openItemsPrompt = (notes?: string) => (openItemsOn() && notes ? `\n${OPEN_ITEMS_RULES}` : '');

export const SEED_ITEMS = 20;
// Seed lines for a reset: the texts of the open and parked items, so the new arbiter does not raise them again. '' when there are none.
export function openItemsSeed(texts: string[]): string {
  if (!texts.length) return '';
  const shown = texts.slice(0, SEED_ITEMS).map((t) => `- ${t.replace(/\s+/g, ' ').slice(0, 200)}`);
  return `Open items shown in the panel now (text only; do not raise them again, the state is in open-items.md):\n${shown.join('\n')}${texts.length > SEED_ITEMS ? `\n… and ${texts.length - SEED_ITEMS} more (open-items.md)` : ''}`;
}
