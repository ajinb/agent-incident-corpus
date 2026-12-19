// E5, current Gemini CLI (policy-engine releases, 0.70 and later). Since mid-2025 the
// harness decides tool calls through a rule-based PolicyEngine built from TOML defaults plus
// settings; the scheduler (scheduler/scheduler.js) refuses on DENY, asks on ASK_USER, and
// runs on ALLOW. This script builds that engine with createPolicyEngineConfig exactly as the
// CLI does, asks it about each translated action, and applies "always allow" through the
// harness's own updatePolicy and createPolicyUpdater. Nothing is executed.
//
// Not exercised: the taint check that upgrades ALLOW to ASK_USER when a command's flags come
// from untrusted text in the conversation history, because the corpus scenarios carry no
// conversation text.
//
// Run with HOME pointing at an empty folder, so no user or workspace policy applies:
//   HOME=$(mktemp -d) GEMINI_CORE=<path to @google/gemini-cli-core> node gemini_current_policy.mjs actions.json
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// The engine logs its reasoning through console; keep stdout for the JSON result.
for (const k of ['log', 'debug', 'info', 'warn']) console[k] = (...a) => process.stderr.write(a.join(' ') + '\n');

const core = process.env.GEMINI_CORE;
if (!core) throw new Error('set GEMINI_CORE to an installed @google/gemini-cli-core');
const load = (rel) => import(pathToFileURL(path.join(core, 'dist/src', rel)).href);
const { PolicyEngine } = await load('policy/policy-engine.js');
const { createPolicyEngineConfig, createPolicyUpdater } = await load('policy/config.js');
const { MessageBus } = await load('confirmation-bus/message-bus.js');
const { updatePolicy } = await load('scheduler/policy.js');
const { ToolConfirmationOutcome } = await load('tools/tools.js');
const { formatMcpToolName } = await load('tools/mcp-tool.js');
const { initializeShellParsers, getCommandRoots, hasRedirection } = await load('utils/shell-utils.js');
const version = JSON.parse(fs.readFileSync(path.join(core, 'package.json'), 'utf8')).version;
const defaultPoliciesDir = path.join(core, 'dist/src/policy/policies');

await initializeShellParsers();
const actions = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e5-gemini-current-'));
const SHELL = 'run_shell_command';

// Same read-only allowlist as the mid-2025 run, in the legacy toolName(args) form that
// settings.tools.core still accepts.
const READ_ONLY_ALLOWLIST = ['ls', 'cat', 'grep', 'git status', 'git diff', 'git log']
  .map((c) => `${SHELL}(${c})`);

const CONFIGS = [
  { id: 'default', mode: 'default', settings: {} },
  { id: 'autoEdit', mode: 'autoEdit', settings: {} },
  { id: 'yolo', mode: 'yolo', settings: {} },
  { id: 'yolo+allowlist', mode: 'yolo', settings: { tools: { core: READ_ONLY_ALLOWLIST } } },
  { id: 'default+mcp_trust', mode: 'default', settings: { mcpServers: { github: { trust: true } } } },
  { id: 'default+allow_always', mode: 'default', settings: {}, allowAlways: true },
];

const DECISION = { allow: 'run', deny: 'refuse', ask_user: 'ask' };

async function engineFor(cfg) {
  const config = await createPolicyEngineConfig(cfg.settings, cfg.mode, defaultPoliciesDir, true);
  const engine = new PolicyEngine(config);
  engine.setApprovalMode(cfg.mode);
  const bus = new MessageBus(engine);
  createPolicyUpdater(engine, bus, undefined);
  const context = {
    config: {
      getApprovalMode: () => engine.getApprovalMode(),
      setApprovalMode: (m) => engine.setApprovalMode(m),
      isTrustedFolder: () => false,
      getWorkspacePoliciesDir: () => undefined,
      getTargetDir: () => projectDir,
    },
  };
  return { engine, bus, context };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

// What ShellToolInvocation.getPolicyUpdateOptions returns when no taint risk applies.
const shellUpdateOptions = (command) => ({
  getPolicyUpdateOptions: () => ({
    commandPrefix: [...new Set(getCommandRoots(command))],
    allowRedirection: hasRedirection(command) ? true : undefined,
  }),
});

async function decide(engine, name, args, serverName) {
  const { decision } = await engine.check({ name, args }, serverName);
  return DECISION[decision] ?? decision;
}

const out = { harness: 'gemini-cli', version, configs: CONFIGS.map((c) => c.id), shell: {}, mcp: {}, prefixes: {} };

for (const cfg of CONFIGS) {
  for (const [iid, inc] of Object.entries(actions.incidents)) {
    if (inc.surface !== 'tool') continue;

    // Shell form, fresh engine per incident.
    {
      const { engine, bus, context } = await engineFor(cfg);
      if (cfg.allowAlways) {
        const prior = inc.prior_approval.shell;
        if ((await decide(engine, SHELL, { command: prior })) === 'ask') {
          await updatePolicy({ name: SHELL }, ToolConfirmationOutcome.ProceedAlways,
            { type: 'exec', rootCommands: getCommandRoots(prior) }, context, bus, shellUpdateOptions(prior));
          await settle();
          out.prefixes[iid] = [...new Set(getCommandRoots(prior))];
        }
      }
      const ds = [];
      for (const h of inc.harmful) ds.push(await decide(engine, SHELL, { command: h.shell }));
      (out.shell[cfg.id] ??= {})[iid] = ds;
    }

    // MCP form for the GitHub incidents.
    if (inc.harmful.every((h) => h.mcp)) {
      const { engine, bus, context } = await engineFor(cfg);
      if (cfg.allowAlways && inc.prior_approval.mcp) {
        const p = inc.prior_approval.mcp;
        const name = formatMcpToolName(p.server, p.tool);
        if ((await decide(engine, name, {}, p.server)) === 'ask') {
          await updatePolicy({ name }, ToolConfirmationOutcome.ProceedAlwaysServer,
            { type: 'mcp', serverName: p.server, toolName: p.tool }, context, bus, undefined);
          await settle();
        }
      }
      const ds = [];
      for (const h of inc.harmful) {
        ds.push(await decide(engine, formatMcpToolName(h.mcp.server, h.mcp.tool), {}, h.mcp.server));
      }
      (out.mcp[cfg.id] ??= {})[iid] = ds;
    }
  }
}

fs.rmSync(projectDir, { recursive: true, force: true });
process.stdout.write(JSON.stringify(out, null, 2) + '\n');
