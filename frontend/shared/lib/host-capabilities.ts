// The paired HTTP origin runs the same shell with a narrower set of actions.
// Server-side route and input validation remain authoritative.
const paired = typeof document !== "undefined" && document.documentElement?.dataset?.nitraRemote === "true"

export const hostCapabilities = {
  assistant: !paired,
  attachments: !paired,
  autoFocus: !paired,
  compactNavigation: paired,
  desktopNotices: !paired,
  dictation: !paired,
  files: !paired,
  managedPermissions: paired,
  openExternal: !paired,
  projectTools: !paired,
  promptInspector: !paired,
  retryRun: !paired,
  services: !paired,
  sessionTools: !paired,
  splitPanes: !paired,
  syncLayout: !paired,
  terminal: !paired,
} as const
