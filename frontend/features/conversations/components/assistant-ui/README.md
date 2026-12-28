# Official assistant-ui registry components

These files are copied from the official assistant-ui registry, rather than a
custom recreation of its UI. Imported on 2026-10-23, compatible with the locked
`@assistant-ui/react` 0.15.31 runtime. The upstream MIT license is in `LICENSE`.

Entry: https://r.assistant-ui.com/thread.json

Registry dependencies: `attachment`, `file`, `follow-up-suggestions`, `image`,
`markdown-text`, `tooltip-icon-button`, `tool-fallback`, `tool-group`,
and `elements-collapsible-root` (all at `https://r.assistant-ui.com/{name}.json`).
Supporting hooks and utilities are also copied from those registry entries.
Missing shadcn UI dependencies use the official `new-york` registry; existing
project UI components are reused.

Local integration changes in `elements/thread.aui.tsx` include localized labels,
configurable Enter or Ctrl/Command+Enter sending, the 32,000 character limit, attachment handling,
compact spacing and slots for application controls and pending questions. Keep
these integrations when updating from the registry. The application toolbar is
composed separately in `frontend/features/conversations/ui/controls.tsx`; messages and the composer
continue to use the registry components.

The thread uses a shared 56rem reading width for messages and the composer.
Short interactive conversations sit above the docked composer, keeping the
latest reply close to the input; history-only views retain top alignment.
Message spacing is reduced locally. Keep user and assistant bodies mounted under their message roots. During pane resizing the reader fixes the height of distant rows and hides their children with CSS so streaming updates can continue without detaching DOM nodes.

The `readOnly` prop reuses the same message, Markdown and tool components for
explicit history-only mode, hiding the composer and suggestions. Both session
modes mount through the same chat bridge.

`frontend/features/conversations/ui/panel.tsx` supplies the existing external-store runtime, history
pagination, workspace/project information, and application-specific approvals. Tool
entries are converted to the official args/result format in `frontend/features/conversations/model/messages.ts`;
messages, composer, tool disclosures and Markdown use the registry components.
Exclude private reasoning parts from the thread.
Keep the status-only fallback for unrecognized tools. It cannot render arbitrary
arguments, outputs or approval forms. `ui/tool-activity.tsx` provides execution
step disclosures and reads scoped details after expansion. The independent
question and approval controls remain outside collapsed tool groups.

The shared workspace build supplies the Tailwind utilities and animation styles for all readers. The chat build adds the conversation stylesheet. Run `npm run build` to rebuild both. `frontend/features/conversations/ui/chat.css` contains the stylesheet imports, legacy mount bridge, a scoped
Preflight reset, and compact application toolbar/overlay styles. Do not add a global reset to the old pages.

The external-store runtime sends through `composer.send`, including the send
button and the configured send shortcut during an active turn. The controller uses Codex `turn/steer` or another Antigravity `session/prompt` on the active connection to deliver a supplement. Unsupported
edit/regenerate actions remain hidden. Tool groups and common labels use the shared application locale. Context, management and search controls live in
`frontend/features/conversations/ui/controls.tsx`; `frontend/features/conversations/runtime/drafts.ts` adapts persistent drafts.


The conversation toolbar reuses the registry `TooltipIconButton` and shared
shadcn `Button`, `Badge`, `Input` and `NativeSelect` components. Application-only
settings and session management use Radix `Popover`, `DropdownMenu` and
`Collapsible`, matching the primitives used by the registry. These overlays
portal into the chat panel so they inherit its theme and remain interactive
inside the native conversation dialog. Escape dismisses overlays; editor and
search dismissal restore focus to their triggering controls. Running/approval
state stays in the toolbar; the footer is reserved for actionable notices and
errors. The session page omits its duplicate large heading to give the shared
browser and message viewport more space.


`Thread.composerControls` is an optional React node slot in the existing
`ComposerAction` row, next to attachments. Nitra supplies its model/effort/mode
popover through that slot, keeping the registry composer and runtime intact.
The popover opens above the composer and portals into the chat panel. Read-only
history retains a header context control because it has no composer. Page scope
and execution-environment filters live in the conversation list; the environment
picker is hidden when the inventory contains only one environment.

`Thread.composer` replaces the composer in its existing viewport footer while a
structured `item/tool/requestUserInput` request is pending. Nitra renders
`chat/questions.tsx` there with radio options, custom answers and multi-question
navigation. Synchronous replies use the pending request ID through the approval endpoint;
asynchronous questions use the separate `/chat/question` endpoint.
The normal message/attachment draft stays in the runtime and returns afterward.
Permission approvals and MCP forms retain their separate approval controls.

Registry sources belong to the conversations feature, while generic shadcn controls
belong to `frontend/shared/ui/primitives`. When updating registry files, choose
this feature directory as the destination and retain imports from shared controls;
do not generate another assistant-ui tree under the shared component alias.

## Composer integrations

Use `TriggerPopoverRoot` for both trigger characters. The mention and command
adapters supply the lists. Live completions are scoped by environment, agent,
session, project and path. The input history hook yields to an open popover.
Keep the experimental adapter hooks inside the conversation feature.

Selected excerpts use the selection toolbar and composer quote primitives.
Persist quotes with drafts, then send them as Markdown blockquotes. Quoted
project names do not grant access. Codex dictation supplies cumulative
transcripts to the runtime. Read-aloud uses the host speech synthesis API.

The explicit text queue shares the conversation draft store. A scoped
external-store runtime renders the queue while the main composer retains
native steering. Prioritizing a message changes the pending order without
interrupting the active turn. A successful turn releases one queued message
when the composer is clear. Restored idle queues require an explicit send.
