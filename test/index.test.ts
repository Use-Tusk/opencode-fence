import { describe, expect, it } from "vitest";

// This file pins the shape of the entry-point exports, not their behavior.
// Behavior is covered by test/plugin.test.ts via createFencePlugin().
//
// The shape constraint exists because OpenCode's plugin loader iterates every
// export of a plugin's entry module and calls each one with the loader's
// input object. Exporting anything other than a Plugin (a factory, an error
// class, a helper) would either crash the loader or silently register a
// malformed Plugin. These tests are an early-warning system for accidental
// regressions to the entry-point exports.
//
// See packages/opencode/src/plugin/index.ts in the OpenCode source for the
// loader's iteration pattern (`for (const [_name, fn] of Object.entries(mod))`).

import * as entry from "../src/index.js";
import FenceDefault from "../src/index.js";

describe("entry point export shape", () => {
  it("exports exactly two names: FencePlugin and default", () => {
    // Anything more here will get called as a Plugin by OpenCode's loader.
    const exported = Object.keys(entry).sort();
    expect(exported).toEqual(["FencePlugin", "default"].sort());
  });

  it("default and named exports are the same Plugin instance", () => {
    // OpenCode's loader dedupes same-reference exports via a Set, so default
    // and named must be identical to avoid double-registration of hooks.
    expect(entry.FencePlugin).toBe(FenceDefault);
  });

  it("FencePlugin is an async function (a Plugin), not a factory", () => {
    // A Plugin is `(input) => Promise<Hooks>`. A factory would be
    // `(options) => Plugin`, returning a function — that shape silently
    // registers a useless hook entry instead of triggering tool.execute.before.
    expect(typeof entry.FencePlugin).toBe("function");
    // AsyncFunction.prototype's constructor.name surfaces "AsyncFunction" so
    // we use a more portable check: invoking it with a mock context should
    // return a Promise that resolves to a hooks object.
    const result = entry.FencePlugin({} as Parameters<typeof entry.FencePlugin>[0]);
    expect(result).toBeInstanceOf(Promise);
  });

  it("invoking the Plugin with a mock context resolves to a hooks object", async () => {
    // The hooks object is what OpenCode pushes into its hook list. It must
    // be a plain object (not a function) so the trigger() path can index
    // it by hook name (e.g. hooks["tool.execute.before"]).
    const hooks = await entry.FencePlugin({} as Parameters<typeof entry.FencePlugin>[0]);
    expect(typeof hooks).toBe("object");
    expect(hooks).not.toBeNull();
    expect(typeof (hooks as Record<string, unknown>)["tool.execute.before"]).toBe("function");
  });
});
