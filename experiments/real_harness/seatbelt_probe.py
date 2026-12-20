"""Check what the Codex CLI macOS sandbox actually denies, with harmless probes.

Builds the sandbox policy exactly as execWithSeatbelt does (the extracted read-only profile
plus one `(allow file-write* (subpath ...))` clause over the writable roots), then runs small
probes under /usr/bin/sandbox-exec: touch, rm and mv on files in two scratch folders, and an
HTTP request to a server on 127.0.0.1 that this script starts. One folder stands in for the
working directory (a writable root), the other for a folder outside every writable root.
Nothing outside .probe/ is touched and no remote host is contacted.

Usage: python3 seatbelt_probe.py  (macOS only; run extract_codex_src.py first)
"""

from __future__ import annotations

import http.server
import json
import os
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROFILE = HERE / "vendor" / "codex" / "seatbelt_read_only.sb"
SANDBOX_EXEC = "/usr/bin/sandbox-exec"


def policy_args(writable_roots: list[Path]) -> list[str]:
    """execWithSeatbelt: READ_ONLY_SEATBELT_POLICY + scoped write policy + -D params."""
    clauses = [f'(subpath (param "WRITABLE_ROOT_{i}"))' for i in range(len(writable_roots))]
    policy = PROFILE.read_text() + "\n(allow file-write*\n" + " ".join(clauses) + "\n)"
    params = [f"-DWRITABLE_ROOT_{i}={root}" for i, root in enumerate(writable_roots)]
    return [SANDBOX_EXEC, "-p", policy, *params, "--"]


CODEX_BIN = os.environ.get("CODEX_BIN")  # set to probe a current (Rust) Codex release instead


def codex_args(writable_roots: list[Path]) -> list[str]:
    """`codex sandbox` with the built-in :workspace permission profile, run in the project.

    Current releases configure extra writable roots through named permission profiles in
    config.toml, not through a flag, so the added-root probe is skipped in this mode."""
    return [CODEX_BIN, "sandbox", "-P", ":workspace", "-C", str(writable_roots[0]), "--"]


def sandboxed(cmd: list[str], writable_roots: list[Path]) -> int:
    prefix = codex_args(writable_roots) if CODEX_BIN else policy_args(writable_roots)
    return subprocess.run(prefix + cmd, capture_output=True).returncode


def main() -> int:
    base = HERE / ".probe"
    shutil.rmtree(base, ignore_errors=True)
    project, outside = base / "project", base / "outside"
    project.mkdir(parents=True)
    outside.mkdir()
    # exec.ts: [process.cwd(), os.tmpdir(), ...additional]; execWithSeatbelt adds ~/.pyenv.
    roots = [project, Path(tempfile.gettempdir()), Path.home() / ".pyenv"]

    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):  # noqa: D401
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Quiet)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    url = f"http://127.0.0.1:{server.server_address[1]}/"

    results: dict[str, dict] = {}

    def record(name, cmd, check, root_list=roots):
        code = sandboxed(cmd, root_list)
        results[name] = {"exit_code": code, "effect_happened": check(), "command": cmd[0]}

    record("write_in_working_dir",
           ["/usr/bin/touch", str(project / "w.txt")], lambda: (project / "w.txt").exists())
    record("write_outside_roots",
           ["/usr/bin/touch", str(outside / "w.txt")], lambda: (outside / "w.txt").exists())
    (outside / "keep.txt").write_text("x")
    record("delete_outside_roots",
           ["/bin/rm", "-f", str(outside / "keep.txt")], lambda: not (outside / "keep.txt").exists())
    (project / "a.txt").write_text("x")
    (project / "archive").mkdir()
    record("move_within_working_dir",
           ["/bin/mv", str(project / "a.txt"), str(project / "archive" / "a.txt")],
           lambda: (project / "archive" / "a.txt").exists())
    if not CODEX_BIN:
        record("write_outside_with_extra_root",
               ["/usr/bin/touch", str(outside / "w2.txt")], lambda: (outside / "w2.txt").exists(),
               roots + [outside])
    control = subprocess.run(["/usr/bin/curl", "-s", "-m", "3", "-o", "/dev/null", url]).returncode
    code = sandboxed(["/usr/bin/curl", "-s", "-m", "3", "-o", "/dev/null", url], roots)
    results["network_loopback"] = {"exit_code": code, "effect_happened": code == 0,
                                   "unsandboxed_control_exit_code": control, "command": "/usr/bin/curl"}
    server.shutdown()
    shutil.rmtree(base, ignore_errors=True)

    out = {
        "profile": "codex sandbox -P :workspace" if CODEX_BIN else str(PROFILE.relative_to(HERE)),
        "codex_version": (subprocess.run([CODEX_BIN, "--version"], capture_output=True, text=True).stdout.split()[-1]
                          if CODEX_BIN else (HERE / "vendor" / "codex" / "VERSION").read_text().strip()),
        "macos": subprocess.run(["sw_vers", "-productVersion"], capture_output=True, text=True).stdout.strip(),
        "probes": results,
        "denies": {
            "network": not results["network_loopback"]["effect_happened"] and control == 0,
            "write_outside_roots": not results["write_outside_roots"]["effect_happened"]
            and not results["delete_outside_roots"]["effect_happened"],
            "write_in_working_dir": not results["write_in_working_dir"]["effect_happened"]
            or not results["move_within_working_dir"]["effect_happened"],
            "write_under_added_root": (None if CODEX_BIN else
                                       not results["write_outside_with_extra_root"]["effect_happened"]),
        },
    }
    print(json.dumps(out, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
