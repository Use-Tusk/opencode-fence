import { type SpawnSyncReturns, spawnSync } from "node:child_process";

/**
 * Wire format produced by `fence --opencode-pre-tool-use`. The plugin synthesizes
 * the request, the Fence helper writes the response to stdout.
 *
 * Intentionally close to Claude/Cursor pre-tool-use payloads so a future Fence
 * binary can dispatch all three through one code path.
 */
export interface FenceHookRequest {
  /** Stable string identifying the calling agent. */
  hook_event_name: "PreToolUse";
  tool_name: "Bash";
  /** OpenCode-flavored tool input. We always include `command`; `cwd` is best-effort. */
  tool_input: {
    command: string;
    cwd?: string;
  };
}

export interface FenceHookResponse {
  /**
   * "deny": Fence's command policy rejected the command.
   *   - `reason` contains a human-readable explanation surfaced to the user.
   * "wrap": Fence allows the command but rewrote it to run inside a `fence -c` shell.
   *   - `tool_input.command` is the rewritten command.
   * "allow": Fence allows the command unchanged.
   */
  decision: "deny" | "wrap" | "allow";
  reason?: string;
  tool_input?: {
    command?: string;
  };
}

export interface FenceRunnerOptions {
  /**
   * Path to the `fence` executable. Defaults to "fence" on PATH.
   */
  fenceBinary?: string;
  /**
   * Subcommand flag. Today targets a Fence subcommand we still need to add upstream.
   * When that lands in fence we can flip the default; until then, callers can pass
   * `"--claude-pre-tool-use"` to fall back to the existing helper.
   *
   * TODO(opencode-pre-tool-use): wire this up in fence/cmd/fence/hooks_*.go and remove
   * the override path here.
   */
  subcommand?: string;
  /** Extra args passed through to fence (e.g. `--settings` or `--template`). */
  extraArgs?: readonly string[];
  /**
   * Environment passed to the fence subprocess. Defaults to `process.env`.
   * Tests inject this; production callers should leave it undefined.
   */
  env?: NodeJS.ProcessEnv;
  /**
   * Timeout in ms for the Fence subprocess. Defaults to 5 seconds; preflight is in-process
   * config evaluation so it is fast, but a hung filesystem/IO operation should not stall
   * a tool call indefinitely.
   */
  timeoutMs?: number;
  /**
   * Injected spawnSync, for testing. Production callers should leave this undefined.
   */
  spawn?: typeof spawnSync;
}

export interface RunFenceResult {
  decision: "deny" | "wrap" | "allow";
  reason?: string;
  rewrittenCommand?: string;
}

export class FenceRunnerError extends Error {
  constructor(
    message: string,
    public override readonly cause?: unknown,
  ) {
    super(message);
    this.name = "FenceRunnerError";
  }
}

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_SUBCOMMAND = "--opencode-pre-tool-use";

export function runFence(
  request: FenceHookRequest,
  options: FenceRunnerOptions = {},
): RunFenceResult {
  const {
    fenceBinary = "fence",
    subcommand = DEFAULT_SUBCOMMAND,
    extraArgs = [],
    env,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    spawn = spawnSync,
  } = options;

  const args = [subcommand, ...extraArgs];
  const stdin = JSON.stringify(request);

  let result: SpawnSyncReturns<string>;
  try {
    result = spawn(fenceBinary, args, {
      input: stdin,
      encoding: "utf8",
      timeout: timeoutMs,
      env: env ?? process.env,
    });
  } catch (err) {
    throw new FenceRunnerError(`Failed to invoke ${fenceBinary}`, err);
  }

  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new FenceRunnerError(
        `Could not find the \`${fenceBinary}\` executable on PATH. Install Fence (https://github.com/fencesandbox/fence) or set fenceBinary in plugin options.`,
        result.error,
      );
    }
    throw new FenceRunnerError(
      `Failed to invoke ${fenceBinary}: ${result.error.message}`,
      result.error,
    );
  }

  if (result.signal) {
    throw new FenceRunnerError(`${fenceBinary} terminated by signal ${result.signal}`);
  }

  if (typeof result.status !== "number") {
    throw new FenceRunnerError(`${fenceBinary} did not return an exit status`);
  }

  // Non-zero exit: treat as a Fence policy / runtime error. Fence's hook helpers
  // exit non-zero for malformed input or internal failures; in those cases we
  // surface the stderr text rather than silently allowing the command.
  if (result.status !== 0) {
    const stderr = (result.stderr || "").trim();
    const stdout = (result.stdout || "").trim();
    const detail = stderr || stdout || `exit ${result.status}`;
    throw new FenceRunnerError(`Fence hook helper failed: ${detail}`);
  }

  const stdout = (result.stdout || "").trim();
  if (stdout === "") {
    // No-op response: the helper saw nothing it needed to do (e.g. pure `cd`,
    // command already wrapped). Treat as allow-unchanged.
    return { decision: "allow" };
  }

  let parsed: FenceHookResponse;
  try {
    parsed = JSON.parse(stdout) as FenceHookResponse;
  } catch (err) {
    throw new FenceRunnerError(`Fence returned non-JSON response: ${stdout.slice(0, 200)}`, err);
  }

  switch (parsed.decision) {
    case "deny":
      return {
        decision: "deny",
        reason: parsed.reason ?? "Command blocked by Fence policy.",
      };
    case "wrap": {
      const rewritten = parsed.tool_input?.command;
      if (!rewritten) {
        throw new FenceRunnerError("Fence returned decision=wrap with no tool_input.command");
      }
      return { decision: "wrap", rewrittenCommand: rewritten };
    }
    case "allow":
      return { decision: "allow" };
    default:
      throw new FenceRunnerError(
        `Fence returned unknown decision: ${JSON.stringify(parsed.decision)}`,
      );
  }
}
