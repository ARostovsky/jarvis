Staged by the release workflow before a bundle build: `server/` (a repo
export plus production node_modules) and `node/` (a relocatable node dist).
See desktop/README.md. This placeholder keeps the directory present in a
fresh checkout so the tauri build script resource glob always matches.
