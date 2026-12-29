// Run by playwright.config.ts before each worker's server starts: wipes the throwaway folders and writes the server's runners.json, metric-collectors.json, pipelines.json and voice.json (low limits, the worker's sources folders; voice stays off: no worker sets JARVIS_VOICE).
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { writeCollectorConfig, writePipelinesConfig, writeRunnersConfig, writeVoiceConfig } from './runners-config-file.ts';

const [sourcesDir] = process.argv.slice(2);
for (const d of [process.env.XDG_DATA_HOME, sourcesDir, process.env.XDG_CONFIG_HOME]) rmSync(d!, { recursive: true, force: true });
writeRunnersConfig(process.env.XDG_DATA_HOME!, sourcesDir);
writeCollectorConfig(process.env.XDG_DATA_HOME!, join(process.env.XDG_CONFIG_HOME!, 'jarvis', 'metric-collectors'));
writePipelinesConfig(process.env.XDG_DATA_HOME!);
writeVoiceConfig(process.env.XDG_DATA_HOME!);
