import type { Plugin } from "@opencode-ai/plugin";
import { FenceRunnerError, type FenceRunnerOptions, runFence } from "./fence-runner.js";

export interface FencePluginOptions {
  /**
   * Override the path to the `fence` executable. Defaults to `fence` on PATH.
   */
  fenceBinary?: string;
  /**
   * Pass `--settings <path>` through to fence so the plugin uses a specific config
   * file regardless of which directory OpenCode is running in. Mutually exclusive
   * with `template`.
   */
  settingsPath?: string;
  /**
   * Pass `--template <name>` through to fence (e.g. "code", "code-relaxed"). Mutually
   * exclusive with `settingsPath`.
   */
  template?: string;
  /**
   * If true, fail open when fence cannot be invoked (binary missing, helper crashed).
   * Defaults to false: by default, plugin errors block tool execution.
   *
   * Setting this to true is **only** appropriate for development. In production, a
   * silent fail-open turns a security policy into a no-op.
   */
  failOpenOnRunnerError?: boolean;
}

/**
 * createFencePlugin returns an OpenCode `Plugin` that routes the `bash` tool
 * through Fence's pre-tool-use hook, configured with the supplied options.
 *
 * Most users should NOT call this directly. The default export of
 * `@fencesandbox/opencode-fence` is already a `Plugin` with sensible defaults
 * suitable for the `plugin: [...]` array in opencode.json. Use this factory
 * only when you need to override one of the FencePluginOptions (e.g. pinning
 * a specific Fence settings file or template), and write a local plugin shim
 * under .opencode/plugins/ that constructs the Plugin yourself.
 *
 * Why a separate file: OpenCode's plugin loader iterates every export of the
 * package's entry point and calls each one with `(input)` to register hooks.
 * If the entry point exported a factory, OpenCode would call it as
 * `factory(input)` instead of `factory(options)`, silently producing a
 * malformed Plugin instance. Keeping the factory in a sub-path
 * (`@fencesandbox/opencode-fence/factory`) ensures it is never accidentally
 * iterated by the loader.
 *
 * Behavior of the returned Plugin:
 * - For each `tool.execute.before` invocation of the `bash` tool, the plugin
 *   sends the command to Fence's hook helper.
 * - If Fence denies the command, the plugin throws an Error with the Fence
 *   reason; OpenCode surfaces this in the UI and the command does not run.
 * - If Fence allows the command, the plugin rewrites it to run inside
 *   `fence -c "..."`, so the command inherits filesystem and network policy
 *   from Fence's sandbox.
 * - If `FENCE_SANDBOX=1` is set in the environment (i.e. the agent is already
 *   running inside `fence -- opencode`), the plugin enforces deny rules but
 *   skips wrapping — nesting `fence` inside `fence` would double-sandbox
 *   without benefit.
 *
 * Limitation: OpenCode's plugin lifecycle does not currently fire
 * `tool.execute.before` for user-typed `!`-prefixed commands. Those bypass
 * this plugin. See https://github.com/fencesandbox/opencode-fence#limitations.
 */
export const createFencePlugin = (options: FencePluginOptions = {}): Plugin => {
  return async () => {
    return {
      "tool.execute.before": async (input, output) => {
        if (input.tool !== "bash") return;

        // Best-effort extraction. The "bash" tool ships `command: string` on its
        // input; future schema changes would need a small adapter here.
        const args = output.args as Record<string, unknown>;
        const command = typeof args.command === "string" ? args.command : "";
        if (command.trim() === "") return;

        const cwd = typeof args.cwd === "string" ? args.cwd : undefined;
        const runnerOpts = buildRunnerOptions(options);

        let result: ReturnType<typeof runFence>;
        try {
          result = runFence(
            {
              hook_event_name: "PreToolUse",
              tool_name: "Bash",
              tool_input: cwd === undefined ? { command } : { command, cwd },
            },
            runnerOpts,
          );
        } catch (err) {
          if (options.failOpenOnRunnerError && err instanceof FenceRunnerError) {
            // Surface a warning so the user knows policy is not being applied. We
            // still run the command (because failOpenOnRunnerError was set), but
            // we want them to notice in the logs.
            console.warn(
              `[opencode-fence] ${err.message} (continuing because failOpenOnRunnerError=true)`,
            );
            return;
          }
          throw err;
        }

        if (result.decision === "deny") {
          throw new Error(`Fence denied this command: ${result.reason}`);
        }

        if (result.decision === "wrap" && result.rewrittenCommand) {
          // Honor the same env contract Fence uses for nested invocations: if the
          // agent is already running inside fence, don't double-wrap.
          if ((runnerOpts.env?.FENCE_SANDBOX ?? process.env.FENCE_SANDBOX) === "1") {
            return;
          }
          args.command = result.rewrittenCommand;
        }

        // decision === "allow" or wrap was suppressed: leave args.command alone.
      },
    };
  };
};

function buildRunnerOptions(options: FencePluginOptions): FenceRunnerOptions {
  if (options.settingsPath && options.template) {
    throw new Error("opencode-fence: settingsPath and template are mutually exclusive");
  }

  const extraArgs: string[] = [];
  if (options.settingsPath) {
    extraArgs.push("--settings", options.settingsPath);
  }
  if (options.template) {
    extraArgs.push("--template", options.template);
  }

  const runnerOpts: FenceRunnerOptions = { extraArgs };
  if (options.fenceBinary !== undefined) {
    runnerOpts.fenceBinary = options.fenceBinary;
  }
  return runnerOpts;
}
