import { checklist } from './checklist.js';
import { crons } from './crons.js';
import { jobs } from './jobs.js';
import { metrics } from './metrics.js';
import { pipeline } from './pipeline.js';

// The registry: one entry per panel kind; the server knows nothing of kinds.
export const PANEL_KINDS = { jobs, pipeline, checklist, metrics, crons };
