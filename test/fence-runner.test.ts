import { describe, expect, it, vi } from "vitest";
import {
  type FenceHookRequest,
  FenceRunnerError,
  type FenceRunnerOptions,
  runFence,
} from "../src/fence-runner.js";

const baseRequest: FenceHookRequest = {
  hook_event_name: "PreToolUse",
  tool_name: "Bash",
  tool_input: { command: "ls" },
};

function makeSpawn(returnValue: {
  status?: number | null;
  signal?: NodeJS.Signals | null;
  stdout?: string;
  stderr?: string;
  error?: Error;
}) {
  // NonNullable strips `undefined` from the indexed access type. Without it,
  // `FenceRunnerOptions["spawn"]` resolves to `typeof spawnSync | undefined`
  // because the property is declared with `?:`, and assigning that into a
  // `?:` property under `exactOptionalPropertyTypes: true` errors out.
  return vi.fn().mockReturnValue({
    pid: 1,
    output: [],
    stdout: returnValue.stdout ?? "",
    stderr: returnValue.stderr ?? "",
    status: returnValue.status ?? 0,
    signal: returnValue.signal ?? null,
    error: returnValue.error,
  }) as unknown as NonNullable<FenceRunnerOptions["spawn"]>;
}

describe("runFence", () => {
  it("returns allow when fence emits an empty stdout", () => {
    const spawn = makeSpawn({ stdout: "" });
    const result = runFence(baseRequest, { spawn });
    expect(result).toEqual({ decision: "allow" });
  });

  it("returns allow when fence emits decision=allow", () => {
    const spawn = makeSpawn({ stdout: JSON.stringify({ decision: "allow" }) });
    const result = runFence(baseRequest, { spawn });
    expect(result).toEqual({ decision: "allow" });
  });

  it("returns deny + reason when fence denies the command", () => {
    const spawn = makeSpawn({
      stdout: JSON.stringify({
        decision: "deny",
        reason: "command blocked: gh repo create matches gh repo create",
      }),
    });
    const result = runFence(baseRequest, { spawn });
    expect(result).toEqual({
      decision: "deny",
      reason: "command blocked: gh repo create matches gh repo create",
    });
  });

  it("falls back to a default reason when fence denies without a reason", () => {
    const spawn = makeSpawn({ stdout: JSON.stringify({ decision: "deny" }) });
    const result = runFence(baseRequest, { spawn });
    expect(result.decision).toBe("deny");
    expect(result.reason).toMatch(/Command blocked/);
  });

  it("returns wrap + rewrittenCommand when fence wraps the command", () => {
    const spawn = makeSpawn({
      stdout: JSON.stringify({
        decision: "wrap",
        tool_input: { command: 'fence -c "ls"' },
      }),
    });
    const result = runFence(baseRequest, { spawn });
    expect(result).toEqual({ decision: "wrap", rewrittenCommand: 'fence -c "ls"' });
  });

  it("throws when fence wraps without a rewritten command", () => {
    const spawn = makeSpawn({ stdout: JSON.stringify({ decision: "wrap" }) });
    expect(() => runFence(baseRequest, { spawn })).toThrowError(FenceRunnerError);
  });

  it("throws FenceRunnerError when the fence binary is missing", () => {
    const enoent = new Error("spawn fence ENOENT") as NodeJS.ErrnoException;
    enoent.code = "ENOENT";
    const spawn = makeSpawn({ error: enoent, status: null });
    expect(() => runFence(baseRequest, { spawn })).toThrowError(/Could not find the `fence` executable/);
  });

  it("surfaces non-zero exit status with stderr text", () => {
    const spawn = makeSpawn({
      status: 2,
      stderr: "fence: settings file not found",
    });
    expect(() => runFence(baseRequest, { spawn })).toThrowError(
      /Fence hook helper failed: fence: settings file not found/,
    );
  });

  it("rejects non-JSON stdout from fence", () => {
    const spawn = makeSpawn({ stdout: "not json at all" });
    expect(() => runFence(baseRequest, { spawn })).toThrowError(/non-JSON response/);
  });

  it("rejects an unknown decision value", () => {
    const spawn = makeSpawn({
      stdout: JSON.stringify({ decision: "shrug" }),
    });
    expect(() => runFence(baseRequest, { spawn })).toThrowError(/unknown decision/);
  });

  it("passes extraArgs to the fence binary", () => {
    const spawn = makeSpawn({ stdout: JSON.stringify({ decision: "allow" }) });
    runFence(baseRequest, {
      spawn,
      extraArgs: ["--settings", "/tmp/policy.json"],
    });
    const callArgs = (spawn as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(callArgs?.[1]).toEqual([
      "--opencode-pre-tool-use",
      "--settings",
      "/tmp/policy.json",
    ]);
  });

  it("respects a custom subcommand override", () => {
    const spawn = makeSpawn({ stdout: JSON.stringify({ decision: "allow" }) });
    runFence(baseRequest, { spawn, subcommand: "--claude-pre-tool-use" });
    const callArgs = (spawn as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(callArgs?.[1]).toEqual(["--claude-pre-tool-use"]);
  });

  it("serializes the request as JSON on stdin", () => {
    const spawn = makeSpawn({ stdout: JSON.stringify({ decision: "allow" }) });
    runFence(baseRequest, { spawn });
    const callArgs = (spawn as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    const opts = callArgs?.[2] as { input: string };
    expect(JSON.parse(opts.input)).toEqual(baseRequest);
  });
});
