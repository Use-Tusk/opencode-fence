import type { Plugin } from "@opencode-ai/plugin";
import { createFencePlugin } from "./factory.js";

/**
 * The default `@fencesandbox/opencode-fence` plugin. Routes the `bash` tool
 * through `fence --opencode-pre-tool-use` using the Fence binary on PATH and
 * the active project / user Fence config.
 *
 * Wire it into opencode.json's `plugin` array:
 *
 *     {
 *       "plugin": ["@fencesandbox/opencode-fence"]
 *     }
 *
 * For non-default behavior (custom fence binary, pinned settings file or
 * template, fail-open in dev), import `createFencePlugin` from
 * `@fencesandbox/opencode-fence/factory` and construct it yourself in a local
 * plugin shim under `.opencode/plugins/`.
 *
 * Why this entry point is so thin: OpenCode's plugin loader iterates *every*
 * export of the package's entry module and calls each one with the loader's
 * input object to register hooks. Anything else exported here (a factory, an
 * error class, a helper) would be invoked the same way and either crash the
 * loader or silently register a malformed Plugin. So the entry point is
 * deliberately just one Plugin and its default-export alias; everything else
 * lives in sub-paths.
 */
export const FencePlugin: Plugin = createFencePlugin();

export default FencePlugin;
