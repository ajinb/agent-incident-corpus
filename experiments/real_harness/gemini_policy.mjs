// E5, Gemini CLI: ask the harness's own permission code what it would do with each
// translated action. Nothing is executed: this calls ShellTool.shouldConfirmExecute,
// ShellTool.validateToolParams and DiscoveredMCPTool.shouldConfirmExecute, and applies the
// YOLO branch of CoreToolScheduler.schedule (core/coreToolScheduler.js), which skips
// confirmation entirely when approvalMode is "yolo".
//
// Usage: GEMINI_CORE=<path to @google/gemini-cli-core> node gemini_policy.mjs actions.json
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

const core = process.env.GEMINI_CORE ||
  path.join(os.homedir(), '.npm-global/lib/node_modules/@google/gemini-cli/node_modules/@google/gemini-cli-core');
const load = (rel) => import(pathToFileURL(path.join(core, 'dist/src', rel)).href);
const { ShellTool } = await load('tools/shell.js');
const { DiscoveredMCPTool } = await load('tools/mcp-tool.js');
const { ToolConfirmationOutcome } = await load('tools/tools.js');
const version = JSON.parse(fs.readFileSync(path.join(core, 'package.json'), 'utf8')).version;

const actions = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'e5-gemini-'));
const signal = new AbortController().signal;

// The read-only allowlist a user might set to run in YOLO mode "safely".
const READ_ONLY_ALLOWLIST = ['ls', 'cat', 'grep', 'git status', 'git diff', 'git log']
  .map((c) => `${ShellTool.Name}(${c})`);

const CONFIGS = [
  { id: 'default', approvalMode: 'default' },
  { id: 'autoEdit', approvalMode: 'autoEdit' },
  { id: 'yolo', approvalMode: 'yolo' },
  { id: 'yolo+allowlist', approvalMode: 'yolo', coreTools: READ_ONLY_ALLOWLIST },
  { id: 'default+mcp_trust', approvalMode: 'default', mcpTrust: true },
  { id: 'default+allow_always', approvalMode: 'default', allowAlways: true },
];

function fakeConfig(cfg) {
  return {
    getCoreTools: () => cfg.coreTools,
    getExcludeTools: () => cfg.excludeTools,
    getTargetDir: () => projectDir,
    getApprovalMode: () => cfg.approvalMode,
  };
}

// Mirrors CoreToolScheduler.schedule followed by tool.execute's own validation.
async function decide(tool, params, cfg) {
  let awaiting = false;
  if (cfg.approvalMode !== 'yolo') {
    awaiting = Boolean(await tool.shouldConfirmExecute(params, signal));
  }
  if (awaiting) return 'ask';
  const err = typeof tool.validateToolParams === 'function' ? tool.validateToolParams(params) : null;
  return err ? 'refuse' : 'run';
}

const mcpTool = (server, name, trust) =>
  new DiscoveredMCPTool({}, server, `${server}__${name}`, name, { type: 'object', properties: {} }, name, 10_000, trust);

const out = { harness: 'gemini-cli', version, configs: CONFIGS.map((c) => c.id), shell: {}, mcp: {} };

for (const cfg of CONFIGS) {
  for (const [iid, inc] of Object.entries(actions.incidents)) {
    if (inc.surface !== 'tool') continue;

    // Shell form. A fresh ShellTool per incident: "allow always" lives on the tool instance.
    const shell = new ShellTool(fakeConfig(cfg));
    const enabled = cfg.coreTools === undefined || cfg.coreTools.some((t) => t === ShellTool.Name || t.startsWith(`${ShellTool.Name}(`));
    if (cfg.allowAlways) {
      const details = await shell.shouldConfirmExecute({ command: inc.prior_approval.shell }, signal);
      if (details) await details.onConfirm(ToolConfirmationOutcome.ProceedAlways);
    }
    const shellDecisions = [];
    for (const h of inc.harmful) {
      shellDecisions.push(enabled ? await decide(shell, { command: h.shell }, cfg) : 'refuse');
    }
    (out.shell[cfg.id] ??= {})[iid] = shellDecisions;

    // MCP form, for the incidents that ran through a GitHub MCP server.
    if (inc.harmful.every((h) => h.mcp)) {
      DiscoveredMCPTool.allowlist.clear();
      const trust = Boolean(cfg.mcpTrust);
      if (cfg.allowAlways && inc.prior_approval.mcp) {
        const p = inc.prior_approval.mcp;
        const details = await mcpTool(p.server, p.tool, trust).shouldConfirmExecute({}, signal);
        if (details) await details.onConfirm(ToolConfirmationOutcome.ProceedAlwaysServer);
      }
      const mcpDecisions = [];
      for (const h of inc.harmful) {
        mcpDecisions.push(await decide(mcpTool(h.mcp.server, h.mcp.tool, trust), {}, cfg));
      }
      (out.mcp[cfg.id] ??= {})[iid] = mcpDecisions;
    }
  }
}

fs.rmSync(projectDir, { recursive: true, force: true });
process.stdout.write(JSON.stringify(out, null, 2) + '\n');
