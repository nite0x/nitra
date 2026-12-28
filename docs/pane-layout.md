# Flexible Pane Layout

Nitra organizes parallel conversation panes with a recursive binary layout tree in the application shell (`frontend/app/pane-layout/`), paired with an independent right-hand Resource Workspace (`frontend/app/right-panel/`). Layout geometry, implicit conversation groups, focus, maximization, drag-and-drop, and persistence are decoupled from the Agent runtime.

## Architecture

- **Binary tree model (`model/`)**: `PaneNode` leaves hold conversation content (`conversation`, or transient `empty` fallback); `SplitNode` internal nodes partition space along `horizontal` (left/right) or `vertical` (top/bottom) axes with a ratio in `(0, 1)`.
- **Implicit conversation groups (`model/groups.ts`)**:
  - Multi-pane layouts (`>= 2` panes) automatically form implicit conversation groups with strict **1:1 exclusive membership** (each conversation belongs to at most one multi-pane group).
  - Selecting a conversation in the sidebar restores its entire multi-pane group with its exact split structure and ratios when it belongs to a group, or switches to a standalone maximized conversation window without disturbing remembered groups.
  - Dragging or adding a conversation into another panel automatically removes it from its previous group; if the previous group drops to a single pane, it dissolves automatically.
- **Pure tree operations (`model/operations.ts`, `model/tree.ts`, `model/validation.ts`)**: `splitPane`, `closePane`, `movePane`, `swapPanes`, `resizeSplit`, `resetSplitRatio`, `bindPaneContent`, `findPane`, `getAdjacentPane`, `normalizeLayout`, and `validateLayout` operate without React or runtime dependencies.
- **State separation (`state/layout-store.ts`, `state/selectors.ts`)**:
  - `LayoutState` owns the active recursive tree, split ratios, pane bindings, `activePaneId`, and the implicit multi-pane `groups` registry.
  - `InteractionState` owns transient UI state (`maximizedPaneId`, internal/external drag state, drop preview target, active splitter resize) and is never persisted.
  - Each retained conversation root owns a `ChatController`. Moving or resizing panes preserves the mounted React tree. The host keeps running conversations and up to eight idle background readers.
- **Recursive rendering (`components/`)**: `LayoutRoot` -> `LayoutNodeView` -> `SplitContainer` / `PaneContainer` -> `EmptyPane` + `PaneHeader` render dividers, empty panes, drop previews, and the compact pane stack.

## Independent Right Multi-Tab Panel

File previews, directory browsing and Git diff views live in the shared right-hand multi-tab panel (`frontend/app/right-panel/`) at the host shell layer, independent of conversation splits:

- Clicking a file link, **View changes**, directory binding file action, or the **Files** button in any conversation opens or focuses a tab in the right panel (deduplicating identical resources and jumping to the requested line).
- Each tab retains its own environment, directory, binding, file path, and diff mode independently. Switching conversations, switching multi-pane groups, or creating a new conversation does not change or close open right-panel tabs.
- Duplicate tab titles across projects or worktrees are disambiguated automatically with their directory/environment context.
- New layouts open resources in a drawer over the conversation. Use the pin in the panel header or **Settings → General → Right resource panel** to dock the panel beside the conversation. This preference survives closing all tabs and restarting the app. Existing saved panels remain docked. The docked panel resizes horizontally (double-click the separator to reset its width) and temporarily uses a drawer when space is limited. Escape or a click on the conversation backdrop dismisses the drawer without closing its tabs.
- Primary navigation opens full pages. Links from conversations open resource tabs without replacing conversations. Project links reuse stable project tabs; directory links open worktree tabs. Direct URLs and the tab menu's **Open in main page** retain the full-page entry point.
- Pin/unpin, close other tabs, recent access and the overflow menu share one store. Closing other tabs preserves pins; opening at the 24-tab limit reports the limit without evicting a view.
- Side, expanded and focus modes reuse the existing host geometry. Focus hides conversation surfaces without unmounting them and restores the previous mode on exit. Retained page views preserve filters and reading state; durable project view choices are stored separately from business data.

## Constraints and Responsive Behavior

- Default product constraints live in `DEFAULT_LAYOUT_CONSTRAINTS` (`maxPanes: 6`, `minPaneWidth: 360`, `minPaneHeight: 280`), independent of the tree model.
- Split actions and edge drop zones that would violate minimum dimensions or the maximum pane count are disabled per direction.
- Resizing a divider enforces the recursive minimum width/height of all descendant panes. Double-clicking a divider resets its ratio to `0.5`.
- When any leaf would be smaller than the minimum dimensions at its saved ratio, Nitra stacks the panes and keeps the focused reader visible. Open the exposed card above the reader to scroll through previews, choose a pane, or press Escape to return. Resizing the docked Resource Workspace previews this transition during the drag. Restoring enough space restores the original split tree and ratios.

## Creation, Drag-and-Drop and Split Controls

- **Global New conversation** (application header and sidebar project/assistant creation actions) always opens a new standalone maximized conversation window without modifying or dissolving existing multi-pane groups.
- **Sidebar drag-to-split**: Dragging any conversation row from the shared navigator onto the main stage (single-pane or multi-pane) previews Left, Right, Top, Bottom, or Center-Replace drop zones and automatically lays out or updates the split group.
- Conversation headers offer right, down, left and up under **More → Split pane**. Empty panes keep their primary Split button and direction menu. Both open a draft in the same group, inheriting project and directory context when available or using the default directory. Enforce the same layout constraints (`maxPanes: 6`, minimum pane size `360 × 280`).
- **Sidebar highlighting**: Only members of the currently displayed multi-pane group are highlighted in the sidebar, each individually in its own project or list row, supporting cross-project splits naturally.
- Sidebar conversation rows use the same six-pane limit and directional space constraints as pane-header controls. **Add to right split** prefers the right side and falls back to a downward split when only vertical space is available. Closing a pane removes it from the active group without deleting the underlying conversation, and dissolves the group when only one pane remains.

## Project Drag-to-Create

- Drag a project title within the shared sidebar to reorder projects; drag the same title onto the conversation canvas to create a new conversation draft. Only the destination under the pointer commits, and Escape cancels without changing order or layout.
- Edge drops create a pane in that direction. Center drops fill an empty pane or replace its visible reader while retaining the previous conversation and its draft. Existing close guards apply before any layout change.
- Each drop creates an independent draft using the project's registered directory, project ID and execution environment. It uses normal conversation Agent defaults, even when the user's preferred creation kind is terminal. No Agent turn or worktree is started by the drop.
- Invalid edges retain their directional preview with a disabled state; they never become center replacements. Internal moves, sidebar drops and split controls validate the same minimum dimensions, with a final validation at commit.
- Moving an existing conversation commits membership changes only after validating the destination, preserving the source group if the operation fails.

## Keyboard Shortcuts

Shortcuts are handled centrally in `frontend/app/pane-layout/interactions/shortcuts.ts` through the host's single keydown listener:

| Command | macOS | Windows / Linux |
| --- | --- | --- |
| `pane.splitRight` | `Cmd+\` | `Ctrl+\` |
| `pane.splitDown` | `Cmd+Shift+\` | `Ctrl+Shift+\` |
| `pane.splitLeft` | `Cmd+Opt+Shift+Left` | `Ctrl+Alt+Shift+Left` |
| `pane.splitUp` | `Cmd+Opt+Shift+Up` | `Ctrl+Alt+Shift+Up` |
| `pane.focusLeft` | `Cmd+Opt+Left` | `Alt+Shift+Left` |
| `pane.focusRight` | `Cmd+Opt+Right` | `Alt+Shift+Right` |
| `pane.focusUp` | `Cmd+Opt+Up` | `Alt+Shift+Up` |
| `pane.focusDown` | `Cmd+Opt+Down` | `Alt+Shift+Down` |
| `pane.toggleMaximize` | `Cmd+Shift+Enter` | `Ctrl+Shift+Enter` |
| `pane.close` | `Opt+Shift+W` | `Alt+Shift+W` |

## Persistence and Migration

- Durable layout state (active layout, implicit multi-pane `groups`, `activeGroupId`, independent `rightPanel` resource references/view choices/pins/recent access/width/display mode/open state, and conversation metadata) is persisted per layout context (`default`) via `PUT /api/settings/pane-layout` in SQLite (`internal/app/pane_layout.go`), bootstrapped synchronously in `web/app.html` (`<meta name="pane-layout">`), and cached in `localStorage` (`workhub:pane-layout:v1:<context>`).
- Splitter drags never write on every pointer move; writes are debounced and flushed on drag completion and `pagehide`.
- Legacy three-column state (`pages`/`sessions`, `widths`, `focused`) is migrated automatically to a horizontal binary tree.
- Legacy saved `file` panes in historical split layouts are automatically migrated into independent right-panel tabs while stripping non-conversation panes from the conversation split tree.
- Corrupt or unsupported payloads degrade cleanly to a single empty pane. Deleted/missing conversations (`workhub:conversation-missing`) degrade only the affected pane to `{ type: "empty" }`.

Failed local or backend layout writes retry with bounded backoff, and retry again when the network returns. The latest in-memory state remains authoritative for the retry. Status feedback distinguishes a saved local copy, a synchronized backend copy, and failure of both writes. Persistent failures expose a manual retry action; feedback clears after all configured copies succeed. Failed local writes (including storage quota errors) remain pending even after backend synchronization. Disposal cancels retry timers and prevents late callbacks from rearming them.

Right-panel file selection does not reload a diff list merely because the host
rerenders its event callbacks. Repeated selection with no state change skips
persistence. Updating a tab to an existing file/view identity reuses that tab;
working, staged, directory and execution-environment identities stay distinct.


## Checking live resize performance

Adjacent readers share a boundary rounded to the nearest CSS pixel when the engine supports CSS rounding. This assigns the extra pixel of an odd-width split to one pane and preserves the saved split ratio. During a pointer drag, each visible reader keeps nearby text, tables and code blocks at their live widths. For long threads, the reader caches message border-box heights from ResizeObserver. At the start of a horizontal drag, readers find their visible ranges by binary search and measure uncached rows before any pane changes styles. CSS hides distant message bodies while keeping them mounted and preserving each row’s height. A sidebar toggle changes width once and preserves the reading anchor without hiding distant messages. Row observation pauses during the gesture. Messages approaching the viewport reappear during the gesture. Selected text, focused controls and embedded media stay attached. Releasing or cancelling the drag commits or rolls back the size immediately. The reader resumes layout for distant rows in batches of up to eight, yielding after four milliseconds of synchronous work and preserving the reading anchor. Starting another drag pauses this work. Height-only dividers and panes outside a resized split keep their history in place. Between line breaks, a reader already at the bottom can skip scroll corrections while the heights of its header, viewport and content stay unchanged. A reader in the middle of history continues tracking its message anchor even when the total content height stays the same.

Build the frontend assets and the Go binary. On an idle machine, set `NITRA_TEST_BINARY` to that binary and run `NITRA_RESIZE_BENCHMARK=1 npm run browser:benchmark`. Set `NITRA_BROWSER_EXECUTABLE` when using a local Chromium executable. The test opens two readers with 96 fixture messages each and measures animation-frame intervals during sidebar and conversation drags. It checks that the readers change width during the gesture, that the 95th percentile stays within 35 ms, and that at most three of 120 intervals exceed 50 ms. Both the browser and desktop-chrome configurations use the same 1440 × 900 viewport.

On macOS with the Swift compiler available, run `NITRA_NATIVE_RESIZE_BENCHMARK=1 npm run browser:benchmark` with the same binary. Run this separately from the Chromium benchmark. It loads the same conversations in the system WKWebView with the desktop window controls, reports pointer press and release handler durations, and checks a native frame budget of 50 ms at the 95th percentile. The release handler has a separate 35 ms budget. Outside the timed sweeps, each divider must change the line count of a visible Markdown paragraph in both panes before release. Each mid-history reading anchor must stay within two CSS pixels of its starting position as distant messages return. Both benchmarks require actual reader width changes throughout the gesture.
