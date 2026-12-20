"""Extract the Codex CLI permission code from an installed @openai/codex package.

The TypeScript CLI ships a source map (dist/cli.js.map) whose sourcesContent is the source
the bundle was built from. We copy four pieces out verbatim, unmodified, into vendor/codex/:
the approval policy (src/approvals.ts) and its two imports, the session "always approve" key
function from src/utils/agent/handle-exec-command.ts, and the macOS Seatbelt profile from
src/utils/agent/sandbox/macos-seatbelt.ts. vendor/ is not committed; rerun this script.

Usage: python3 extract_codex_src.py [path/to/@openai/codex]
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

DEFAULT_PKG = Path("/usr/local/lib/node_modules/@openai/codex")
HERE = Path(__file__).resolve().parent
OUT = HERE / "vendor" / "codex"

COPY = {
    "../src/approvals.ts": "src/approvals.ts",
    "../src/utils/agent/apply-patch.ts": "src/utils/agent/apply-patch.ts",
    "../src/parse-apply-patch.ts": "src/parse-apply-patch.ts",
}


def main() -> int:
    pkg = Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT_PKG
    version = json.loads((pkg / "package.json").read_text())["version"]
    smap = json.loads((pkg / "dist" / "cli.js.map").read_text())
    src = dict(zip(smap["sources"], smap["sourcesContent"]))

    for source, dest in COPY.items():
        target = OUT / dest
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(src[source])

    # deriveCommandKey is module-private; copy the function body as-is and export it.
    handle = src["../src/utils/agent/handle-exec-command.ts"]
    match = re.search(r"function deriveCommandKey\(.*?\n}\n", handle, re.S)
    if not match:
        raise SystemExit("deriveCommandKey not found")
    (OUT / "src" / "derive-command-key.ts").write_text("export " + match.group(0))

    # The read-only Seatbelt profile, a template literal in macos-seatbelt.ts.
    seatbelt = src["../src/utils/agent/sandbox/macos-seatbelt.ts"]
    match = re.search(r"const READ_ONLY_SEATBELT_POLICY = `(.*?)`(?:\.trim\(\))?;", seatbelt, re.S)
    if not match:
        raise SystemExit("READ_ONLY_SEATBELT_POLICY not found")
    (OUT / "seatbelt_read_only.sb").write_text(match.group(1).strip())  # .trim() in source

    (OUT / "package.json").write_text(json.dumps({"type": "module"}) + "\n")
    (OUT / "VERSION").write_text(version + "\n")
    print(f"extracted @openai/codex {version} -> {OUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
