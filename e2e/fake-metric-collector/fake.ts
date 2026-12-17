// Deterministic metric collector for the e2e specs: prints $FAKE_METRICS_DIR/out.json (the object a spec wrote) as it is.
// $FAKE_METRICS_DIR/mode: `exit` fails with a stderr line, `badjson` prints text that is no JSON, `nometrics` prints an object without a metrics array; no file or `ok` prints out.json.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.FAKE_METRICS_DIR ?? '.';
const read = (f: string) => { try { return readFileSync(join(dir, f), 'utf8').trim(); } catch { return ''; } };
const mode = read('mode');
if (mode === 'exit') { console.error('fake metric collector: backend refused the request'); process.exit(1); }
if (mode === 'badjson') { console.log('this is not json'); process.exit(0); }
if (mode === 'nometrics') { console.log(JSON.stringify({ schema: 1 })); process.exit(0); }
console.log(read('out.json') || JSON.stringify({ schema: 1, metrics: [] }));
