# Working in this repo

- Read `CODEMAP.md` before searching or opening files. Navigate from it and open only the files and lines it points to.
- `CODEMAP.md` regenerates itself (at session start and after every edit or shell command via `.claude/settings.json`, and on every commit via `.githooks/pre-commit`). Don't edit it outside the `codemap:manual` blocks; to refresh by hand: `node scripts/codemap.cjs`.
