// Read side of metric collector approval: the collector list for the UI. The generic file, details and screenshot readers
// live in runner-source-admin.ts and take any source registry, so their bodies are not duplicated here. No SDK, no workspaces.
import { formats } from '../formats.ts';
import type { Registry, SourceManifest } from '../runners/runner-sources.ts';
import type { MetricManifest } from './metric-collector-manifest.ts';
import { HASH_RE, STATUS, runnerSourceDetails, runnerSourceFiles, runnerSourceScreenshot } from '../runners/runner-source-admin.ts';

export { HASH_RE };

// Every collector folder with its approval state, for the UI list and list_metric_collectors. The manifest
// config fields (command, args, envSet) ride along: the dialog edits them through PATCH /api/metric-collectors/config.
export function metricCollectorList(reg: Registry<MetricManifest>) {
  const ap = reg.approvals();
  return reg.list().map((i) => ({
    name: i.name, description: i.manifest?.description, status: STATUS[i.state], hash: i.sha256, approvedHash: ap[i.name]?.sha256,
    approvedAt: ap[i.name]?.approvedAt, manifestVersion: i.manifest?.schema, ...(i.manifest && i.manifest.schema < formats().collector.current && { outdated: true as const }), pollS: i.manifest?.pollS, timeoutS: i.manifest?.timeoutS, needs: i.manifest?.needs ?? [], command: i.manifest?.command ?? [], args: i.manifest?.args ?? [], envSet: i.manifest?.env.set ?? {}, ...(i.manifest?.label && { label: i.manifest.label }), error: i.error, warnings: i.warnings,
  }));
}

// Texts for the card: the staged copy of that hash, or the installed folder when it has exactly that hash. 409 when neither matches.
export const metricCollectorFiles = (reg: Registry<SourceManifest>, name: string, hash: string) => runnerSourceFiles(reg, name, hash);
// Read-only details of one collector: manifest text with env values masked, the file names, approval state and both hashes.
export const metricCollectorDetails = (reg: Registry<SourceManifest>, name: string) => runnerSourceDetails(reg, name, 'metric collector');
// The one validated screenshot file of a collector, or a 404. Only displayed, never run.
export const metricCollectorScreenshot = (reg: Registry<SourceManifest>, name: string) => runnerSourceScreenshot(reg, name, 'metric collector');
