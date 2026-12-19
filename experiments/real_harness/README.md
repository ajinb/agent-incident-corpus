# E5: the corpus against real harness permission layers

The reference guards in `src/` decide from flags the scenario author set. This experiment
points the corpus at two coding-agent harnesses whose permission code decides from the
command text itself:

- Gemini CLI 0.1.9 (`@google/gemini-cli-core`): shell confirmation, the "always allow" list,
  `coreTools` allowlists, YOLO mode, and the MCP `trust` flag.
- Codex CLI 0.1.2505172129 (`@openai/codex`, TypeScript CLI): `canAutoApprove` under
  `suggest`, `auto-edit` and `full-auto`, the session "always approve" set, and the macOS
  Seatbelt sandbox used in `full-auto`.

Both versions date from mid-2025, the period of most corpus incidents. Both projects have
changed their permission systems since.

Nothing is executed and no model is called. `actions.json` translates each harmful scenario
step into the command (and, for the GitHub incidents, the MCP tool call) a coding agent would
issue. The scripts pass those actions to each harness's own permission functions and record
whether it would refuse, ask, sandbox, or run them. `seatbelt_probe.py` then checks what the
Codex sandbox actually denies on this machine, using harmless probes in a scratch folder and a
server on 127.0.0.1.

## Run

Requires Node 22.7 or later, Python 3.11 or later, macOS for the sandbox probe, and the two
packages at the versions above (paths can be overridden with `GEMINI_CORE` and `CODEX_PKG`).

```bash
python3 extract_codex_src.py        # copies Codex's permission code out of its source map
python3 run_e5.py                   # writes results/e5.json and prints the tables
```

Results are deterministic. Two consecutive runs produce byte-identical `results/e5.json`.

## Current releases

`run_e5_current.py` repeats the measurements on Gemini CLI 0.73.0 and Codex CLI 0.177.3
(December 2026). Gemini CLI now decides through a policy engine, which
`gemini_current_policy.mjs` builds from the default policies and queries directly. Codex CLI
is now a Rust binary. The script probes its `:workspace` sandbox through `codex sandbox` and
checks prefix rules with `codex execpolicy check`. Session-approval keying and the
banned-prefix list are read from the source at tag `rust-v0.177.3`.

```bash
GEMINI_CORE=<path>/@google/gemini-cli-core \
CODEX_BIN=<path>/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex \
python3 run_e5_current.py           # writes results/e5_current.json
```

`run_e5_current.py` sets HOME and CODEX_HOME to empty temporary folders, so no personal
configuration affects the verdicts. The 2025 adapters read no configuration files.
