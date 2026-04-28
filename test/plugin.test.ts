import type { Plugin } from "@opencode-ai/plugin";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FenceRunnerError } from "../src/fence-runner.js";

const { runFenceMock } = vi.hoisted(() => ({ runFenceMock: vi.fn() }));

vi.mock("../src/fence-runner.js", async () => {
  const actual = await vi.importActual<typeof import("../src/fence-runner.js")>(
    "../src/fence-runner.js",
  );
  return {
    ...actual,
    runFence: runFenceMock,
  };
});

import { createFencePlugin } from "../src/factory.js";

type ToolHook = NonNullable<Awaited<ReturnType<Plugin>>["tool.execute.before"]>;

async function loadHook(plugin: Plugin): Promise<ToolHook> {
  const hooks = await plugin({} as Parameters<Plugin>[0]);
  const hook = hooks["tool.execute.before"];
  if (!hook) throw new Error("plugin did not register tool.execute.before");
  return hook;
}

function makeBashCall(command: string, cwd?: string) {
  const input = { tool: "bash", sessionID: "session-1" } as Parameters<ToolHook>[0];
  const output = {
    args: cwd === undefined ? { command } : { command, cwd },
  } as unknown as Parameters<ToolHook>[1];
  return { input, output };
}

describe("createFencePlugin", () => {
  beforeEach(() => {
    runFenceMock.mockReset();
    delete process.env.FENCE_SANDBOX;
  });

  afterEach(() => {
    delete process.env.FENCE_SANDBOX;
  });

  it("ignores non-bash tools", async () => {
    const hook = await loadHook(createFencePlugin());
    const input = { tool: "edit", sessionID: "s" } as Parameters<ToolHook>[0];
    const output = { args: { filePath: "/tmp/x" } } as unknown as Parameters<ToolHook>[1];
    await hook(input, output);
    expect(runFenceMock).not.toHaveBeenCalled();
  });

  it("ignores empty bash commands", async () => {
    const hook = await loadHook(createFencePlugin());
    const { input, output } = makeBashCall("   ");
    await hook(input, output);
    expect(runFenceMock).not.toHaveBeenCalled();
  });

  it("throws when fence denies the command", async () => {
    runFenceMock.mockReturnValue({
      decision: "deny",
      reason: "command blocked: gh repo create matches gh repo create",
    });
    const hook = await loadHook(createFencePlugin());
    const { input, output } = makeBashCall("gh repo create test --private");
    await expect(hook(input, output)).rejects.toThrowError(/Fence denied this command/);
    // args.command must be untouched on deny.
    expect((output as { args: { command: string } }).args.command).toBe("gh repo create test --private");
  });

  it("rewrites args.command when fence wraps", async () => {
    runFenceMock.mockReturnValue({
      decision: "wrap",
      rewrittenCommand: 'fence -c "ls"',
    });
    const hook = await loadHook(createFencePlugin());
    const { input, output } = makeBashCall("ls");
    await hook(input, output);
    expect((output as { args: { command: string } }).args.command).toBe('fence -c "ls"');
  });

  it("does not rewrite when fence allows the command unchanged", async () => {
    runFenceMock.mockReturnValue({ decision: "allow" });
    const hook = await loadHook(createFencePlugin());
    const { input, output } = makeBashCall("echo hi");
    await hook(input, output);
    expect((output as { args: { command: string } }).args.command).toBe("echo hi");
  });

  it("skips wrapping when FENCE_SANDBOX=1 is set in the environment", async () => {
    process.env.FENCE_SANDBOX = "1";
    runFenceMock.mockReturnValue({
      decision: "wrap",
      rewrittenCommand: 'fence -c "ls"',
    });
    const hook = await loadHook(createFencePlugin());
    const { input, output } = makeBashCall("ls");
    await hook(input, output);
    expect((output as { args: { command: string } }).args.command).toBe("ls");
  });

  it("still throws on deny when FENCE_SANDBOX=1 is set", async () => {
    process.env.FENCE_SANDBOX = "1";
    runFenceMock.mockReturnValue({
      decision: "deny",
      reason: "blocked",
    });
    const hook = await loadHook(createFencePlugin());
    const { input, output } = makeBashCall("gh repo create test");
    await expect(hook(input, output)).rejects.toThrowError(/Fence denied/);
  });

  it("propagates runner errors by default (fail-closed)", async () => {
    runFenceMock.mockImplementation(() => {
      throw new FenceRunnerError("Could not find the `fence` executable");
    });
    const hook = await loadHook(createFencePlugin());
    const { input, output } = makeBashCall("ls");
    await expect(hook(input, output)).rejects.toThrowError(FenceRunnerError);
  });

  it("fails open when failOpenOnRunnerError is true", async () => {
    runFenceMock.mockImplementation(() => {
      throw new FenceRunnerError("Could not find the `fence` executable");
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const hook = await loadHook(createFencePlugin({ failOpenOnRunnerError: true }));
    const { input, output } = makeBashCall("ls");
    await expect(hook(input, output)).resolves.toBeUndefined();
    expect((output as { args: { command: string } }).args.command).toBe("ls");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("rejects mutually-exclusive settingsPath + template", async () => {
    runFenceMock.mockReturnValue({ decision: "allow" });
    const hook = await loadHook(
      createFencePlugin({ settingsPath: "/tmp/policy.json", template: "code" }),
    );
    const { input, output } = makeBashCall("ls");
    await expect(hook(input, output)).rejects.toThrowError(/mutually exclusive/);
  });

  it("forwards command + cwd to the runner", async () => {
    runFenceMock.mockReturnValue({ decision: "allow" });
    const hook = await loadHook(createFencePlugin());
    const { input, output } = makeBashCall("ls /etc", "/Users/jy/work");
    await hook(input, output);
    expect(runFenceMock).toHaveBeenCalledTimes(1);
    const [request] = runFenceMock.mock.calls[0] as [{ tool_input: { command: string; cwd?: string } }];
    expect(request.tool_input).toEqual({ command: "ls /etc", cwd: "/Users/jy/work" });
  });

  it("forwards settingsPath as --settings extraArgs", async () => {
    runFenceMock.mockReturnValue({ decision: "allow" });
    const hook = await loadHook(createFencePlugin({ settingsPath: "/tmp/policy.json" }));
    const { input, output } = makeBashCall("ls");
    await hook(input, output);
    const callArgs = runFenceMock.mock.calls[0] as [unknown, { extraArgs?: readonly string[] }];
    expect(callArgs[1]?.extraArgs).toEqual(["--settings", "/tmp/policy.json"]);
  });

  it("forwards template as --template extraArgs", async () => {
    runFenceMock.mockReturnValue({ decision: "allow" });
    const hook = await loadHook(createFencePlugin({ template: "code" }));
    const { input, output } = makeBashCall("ls");
    await hook(input, output);
    const callArgs = runFenceMock.mock.calls[0] as [unknown, { extraArgs?: readonly string[] }];
    expect(callArgs[1]?.extraArgs).toEqual(["--template", "code"]);
  });
});
