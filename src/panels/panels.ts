// Panels: named blocks of live data in a workspace, fed by server sources and shown pinned in the UI. Generic seam: no knowledge of what a panel holds.
export type Panel = { panelId: string; kind: string; title: string; data: unknown; badge?: { text: string; level: 'active' | 'ok' | 'warn' | 'error' } };
export type PanelStatus = { panelId: string; at: number; ok: boolean; error?: string; detail?: unknown };
type Handler = (action: string, args: any) => unknown | Promise<unknown>;

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });
const same = (a: Panel, b: Panel) => JSON.stringify([a.kind, a.title, a.data, a.badge]) === JSON.stringify([b.kind, b.title, b.data, b.badge]);

// `emit` writes an event (persisting it unless transient); `last` holds the latest persisted panel per id and is shared with the caller so restore() can fill it.
export function createPanels(emit: (type: string, data: object, persist?: object | null) => void, last: Map<string, Panel>) {
  const saved = new Map<string, string>(); // what the log holds per panel id
  const status = new Map<string, PanelStatus>(); // freshness, never persisted
  const handlers = new Map<string, Handler>();

  return {
    // The UI gets an event when the panel differs from the last one; the log gets one only when `logData` (default: data) differs from what it holds, so rows that are rebuilt at start stay out of it. `logData` null: never logged (the owner rebuilds the panel at start).
    setPanel(p: Panel, logData: unknown = p.data) {
      const prev = last.get(p.panelId);
      if (prev && same(prev, p)) return;
      const panel: Panel = { panelId: p.panelId, kind: p.kind, title: p.title, data: p.data, ...(p.badge && { badge: p.badge }) };
      last.set(p.panelId, panel);
      if (logData === null) return emit('panel', panel, null);
      const json = JSON.stringify([p.kind, p.title, logData, p.badge]);
      if (json === saved.get(p.panelId)) return emit('panel', panel, null);
      saved.set(p.panelId, json);
      emit('panel', panel, { data: logData });
    },
    // `persist: false`: the UI is told but the log is not (for a panel that is never logged, so there is nothing to forget on restore).
    removePanel(panelId: string, o?: { persist?: boolean }) {
      saved.delete(panelId);
      if (!last.delete(panelId)) return;
      status.delete(panelId);
      emit('panel_removed', { panelId }, o?.persist === false ? null : undefined);
    },
    setPanelStatus(s: PanelStatus) {
      status.set(s.panelId, s);
      emit('panel_status', s);
    },
    onPanelAction(panelId: string, handler: Handler) {
      handlers.set(panelId, handler);
    },
    // Sorted by id so the order is stable across restarts.
    panels: (): (Panel & { status?: PanelStatus })[] =>
      [...last.values()].sort((a, b) => a.panelId.localeCompare(b.panelId)).map((p) => ({ ...p, status: status.get(p.panelId) })),
    runAction(panelId: string, action: string, args: any) {
      const h = last.has(panelId) ? handlers.get(panelId) : undefined;
      if (!h) throw fail(400, `no panel ${panelId}`);
      return h(action, args);
    },
    // Replays a logged event when rebuilding from events.jsonl; last one per id wins.
    restore(ev: any) {
      if (ev.type === 'panel') {
        const { type, at, ...panel } = ev;
        last.set(panel.panelId, panel);
        saved.set(panel.panelId, JSON.stringify([panel.kind, panel.title, panel.data, panel.badge]));
      } else if (ev.type === 'panel_removed') (last.delete(ev.panelId), saved.delete(ev.panelId));
    },
    // What a freshly connected UI needs on top of the log: the panels as they are now (the log may hold fewer rows) and the transient status events.
    snapshotLines: () => [...[...last.values()].map((p) => ({ type: 'panel', at: Date.now(), ...p })), ...[...status.values()].map((s) => ({ type: 'panel_status', ...s }))].map((e) => JSON.stringify(e)),
  };
}
