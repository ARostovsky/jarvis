// Deterministic metric collector for the e2e specs: prints the samples dir's out.json (the object a spec wrote) as it is.
// The dir comes in SAMPLES_FILE (the docs shots' product-plausible key), FAKE_METRICS_DIR (the e2e default)
// or any other single env value that points at a dir holding out.json (a docs shot's own plausible key).
// <dir>/mode: `exit` fails with a stderr line, `exit:<text>` fails with that text as the stderr line, `badjson` prints text that is no JSON, `nometrics` prints an object without a metrics array; no file or `ok` prints out.json.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const custom = Object.entries(process.env).filter(([k]) => !['SAMPLES_FILE', 'FAKE_METRICS_DIR'].includes(k)).map(([, v]) => v).find((v) => !!v && existsSync(join(v, 'out.json')));
const dir = process.env.SAMPLES_FILE ?? process.env.FAKE_METRICS_DIR ?? custom ?? '.';
const read = (f: string) => { try { return readFileSync(join(dir, f), 'utf8').trim(); } catch { return ''; } };
const mode = read('mode');
// `exit` fails with the stock stderr line; `exit:<text>` fails with the spec's own error text (the
// docs shots' failures must read like the product's, never like a fixture's).
if (mode === 'exit') { console.error('fake metric collector: backend refused the request'); process.exit(1); }
if (mode.startsWith('exit:')) { console.error(mode.slice(5)); process.exit(1); }
if (mode === 'badjson') { console.log('this is not json'); process.exit(0); }
if (mode === 'nometrics') { console.log(JSON.stringify({ schema: 1 })); process.exit(0); }
console.log(read('out.json') || JSON.stringify({ schema: 1, metrics: [] }));
