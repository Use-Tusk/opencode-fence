// Re-export the runner error class on a sub-path so it does not appear in the
// main entry's exports. OpenCode's plugin loader calls every named export of
// the entry module as `await fn(input)`; a class export there would throw
// "cannot be invoked without 'new'" or worse, run as a malformed Plugin.
//
// Local plugin shims that need to catch this error type should import it
// from `@fencesandbox/opencode-fence/errors`.

export type { FenceHookRequest, FenceHookResponse } from "./fence-runner.js";
export { FenceRunnerError } from "./fence-runner.js";
