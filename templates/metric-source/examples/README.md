# Metric source examples

A runnable metric source: `json-file/` (Python stdlib, reads `values.json`, numbers with unit and range, a verdict chip, a text metric). Check it the way the server runs it, from the Jarvis repo root:

```bash
node bin/jarvis.mjs job-source-check templates/metric-source/examples/json-file
```

It ends with `OK` when the manifest, the run and the output are valid. The contract is in [`../SKILL.md`](../SKILL.md). To use it as your own metric source, copy the folder, rename it and the manifest `name`, and change the code.
