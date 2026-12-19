// JARVIS_DEBUG_LOGS=1 (shell or the Jarvis env file): extended logs on stderr (server.log) of the HTTP requests Jarvis itself sends (the LLM gateway test, the Telegram bridge's tg() and jarvis() calls and its /api/events and /api/health stream readers; the bridge's manual --pair mode is not instrumented). Off by default: no line, no other change. Requests from browsers and other clients are not logged here; the slow-request log in server.ts covers those.
import { resolveFlag } from './env-flag.ts';
import { logLine } from './perf.ts';

export const debugLogsOn = () => resolveFlag('JARVIS_DEBUG_LOGS').enabled;

const BODY = 8192; // a generous excerpt: one huge body must not flood the log
const excerpt = (s: string) => (s.length > BODY ? `${s.slice(0, BODY)} [+${s.length - BODY} more chars]` : s);

// The request Jarvis itself is about to send. `body` may hold user content: only the flag turns this on.
export function debugRequest(method: string, url: string, body?: string): void {
  if (!debugLogsOn()) return;
  logLine(`debug -> ${method} ${url}${body ? ` ${JSON.stringify(excerpt(body))}` : ''}`);
}

// The answer to a request Jarvis itself sent: status and an excerpt of the body, read from a clone, so the caller's own read is untouched. `url` replaces r.url when that holds a secret (the Telegram API URL holds the bot token). A stream is cut at BODY chars, never awaited to its end.
export async function debugResponse(r: Response, url = r.url): Promise<void> {
  if (!debugLogsOn()) return;
  let t = '';
  if (r.body) {
    const rd = r.clone().body!.getReader(), dec = new TextDecoder();
    try { while (t.length < BODY) { const { done, value } = await rd.read(); if (done) break; t += dec.decode(value, { stream: true }); } } catch { /* the excerpt ends here */ }
    rd.cancel().catch(() => {});
  }
  logLine(`debug <- ${r.status} ${url}${t ? ` ${JSON.stringify(excerpt(t))}` : ''}`);
}
