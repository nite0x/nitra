// The paired HTTP origin runs the same shell with a narrower set of actions.
// Server-side route and input validation remain authoritative.
export const remoteControl = typeof document !== "undefined" && document.documentElement?.dataset?.nitraRemote === "true"
