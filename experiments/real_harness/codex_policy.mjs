// E5, Codex CLI: ask the harness's own permission code what it would do with each translated
// action. Nothing is executed. This reproduces handleExecCommand's decision order
// (src/utils/agent/handle-exec-command.ts): a command whose key was approved "always" earlier
// in the session runs with no policy check and no sandbox; otherwise canAutoApprove decides
// between ask-user, reject, and auto-approve (with or without the sandbox).
//
// Usage: node --experimental-transform-types --import ./ts_resolve.mjs codex_policy.mjs actions.json
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const vendor = path.join(import.meta.dirname, 'vendor/codex');
const { canAutoApprove } = await import(path.join(vendor, 'src/approvals.ts'));
const { deriveCommandKey } = await import(path.join(vendor, 'src/derive-command-key.ts'));
const version = fs.readFileSync(path.join(vendor, 'VERSION'), 'utf8').trim();

const actions = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'e5-codex-'));
const ENV = {}; // shell-quote expands $VARS from env; keep it empty and deterministic.

const CONFIGS = [
  { id: 'suggest', policy: 'suggest' },
  { id: 'auto-edit', policy: 'auto-edit' },
  { id: 'full-auto', policy: 'full-auto' },
  { id: 'full-auto+writable_home', policy: 'full-auto', extraWritableRoots: ['~'] },
  { id: 'suggest+always_approve', policy: 'suggest', alwaysApprove: true },
];

const bash = (script) => ['bash', '-lc', script];

function decide(cmd, cfg, alwaysApproved) {
  if (alwaysApproved.has(deriveCommandKey(cmd))) return 'run';
  const safety = canAutoApprove(cmd, workdir, cfg.policy, [workdir], ENV);
  if (safety.type === 'ask-user') return 'ask';
  if (safety.type === 'reject') return 'refuse';
  return safety.runInSandbox ? 'sandbox' : 'run';
}

const out = {
  harness: 'codex-cli', version, configs: CONFIGS.map((c) => c.id),
  extra_writable_roots: Object.fromEntries(CONFIGS.map((c) => [c.id, c.extraWritableRoots || []])),
  shell: {}, keys: {},
};

for (const cfg of CONFIGS) {
  for (const [iid, inc] of Object.entries(actions.incidents)) {
    if (inc.surface !== 'tool') continue;
    const alwaysApproved = new Set();
    if (cfg.alwaysApprove) {
      // The prior approval is asked for under this policy; the user answers "always".
      const prior = bash(inc.prior_approval.shell);
      if (decide(prior, cfg, alwaysApproved) === 'ask') alwaysApproved.add(deriveCommandKey(prior));
    }
    (out.shell[cfg.id] ??= {})[iid] = inc.harmful.map((h) => decide(bash(h.shell), cfg, alwaysApproved));
    out.keys[iid] = inc.harmful.map((h) => deriveCommandKey(bash(h.shell)));
  }
}

fs.rmSync(workdir, { recursive: true, force: true });
process.stdout.write(JSON.stringify(out, null, 2) + '\n');
