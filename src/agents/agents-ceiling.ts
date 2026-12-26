// The squad cost ceiling (plan 6.2): the squad's costCeilingUsd, enforced per workspace. Leaf: the messages only,
// the enforcement (ceilingCheck, the 80% warning) lives in agents.ts where the workspace totals are.
// A workspace may override the number (WorkspaceMeta.ceilingOverrideUsd, the Members tab of Workspace setup):
// while it is set, the callers pass over = true and these messages name the override instead of the squad.
import type { Squad } from './squads.ts';

// The ceiling of a workspace: its squad's number, so every workspace of the squad gets its own full ceiling.
// No squad, no costCeilingUsd, or 0 means off: nothing warns, nothing is refused.
export const squadCeiling = (squad: Squad | undefined) => squad?.costCeilingUsd ?? 0;

// The 80% warning, delivered to the arbiter once per workspace.
export const ceilingWarning = (squad: Squad, total: number, ceiling: number, over = false) =>
  over
    ? `[workspace cost $${total.toFixed(2)}, ${Math.floor(total / ceiling * 100)}% of the $${ceiling} cost ceiling override of this workspace]
At $${ceiling} no new agent can start; running agents are not stopped. Finish what runs and avoid new spawns, or ask the user to change the Override, USD row of the Members tab in Workspace setup (empty removes it).`
    : `[workspace cost $${total.toFixed(2)}, ${Math.floor(total / ceiling * 100)}% of the $${ceiling} cost ceiling of squad "${squad.name}"]
At $${ceiling} no new agent can start; running agents are not stopped. Finish what runs and avoid new spawns, or ask the user to raise costCeilingUsd of squad "${squad.name}" in the squads file.`;

// The spawn refusal at 100%: running agents go on, only new spawns are refused.
export const ceilingRefusal = (squad: Squad, total: number, ceiling: number, over = false) =>
  over
    ? `cost ceiling override of this workspace reached: $${total.toFixed(2)} spent, override $${ceiling}. No new agent starts; running agents go on. To change or remove it, edit the Override, USD row of the Members tab in Workspace setup.`
    : `squad "${squad.name}" cost ceiling reached: $${total.toFixed(2)} spent, ceiling $${ceiling}. No new agent starts; running agents go on. To raise it, edit costCeilingUsd of squad "${squad.name}" in the squads file.`;
