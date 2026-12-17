# Metric collector examples

A runnable metric collector: `json-file/` (Python stdlib, reads `values.json`, numbers with unit and range, a verdict chip, a text metric). Check it the way the server runs it, from the Jarvis repo root:

```bash
node bin/jarvis.mjs metric-collector-check templates/metric-collector/examples/json-file
```

It ends with `OK` when the manifest, the run and the output are valid. The contract is in [`../SKILL.md`](../SKILL.md). To use it as your own metric collector, copy the folder, rename it and the manifest `name`, and change the code.
