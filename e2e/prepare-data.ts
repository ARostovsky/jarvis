// Run by playwright.config.ts before each worker's server starts: wipes the throwaway folders and writes the server's runners.json (low limits, the worker's runner sources folder).
import { rmSync } from 'node:fs';
import { writeRunnersConfig } from './runners-config-file.ts';

const [sourcesDir] = process.argv.slice(2);
for (const d of [process.env.XDG_DATA_HOME, sourcesDir, process.env.XDG_CONFIG_HOME]) rmSync(d!, { recursive: true, force: true });
writeRunnersConfig(process.env.XDG_DATA_HOME!, sourcesDir);
