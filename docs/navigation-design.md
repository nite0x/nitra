# Shared application navigation

Nitra keeps the conversation navigator beside the active pane. Desktop and browser share this layout.

## Entry points

- Conversations is the landing view and always occupies the shared sidebar. The fixed 36px sidebar toolbar keeps native window controls, **Back**, **Forward**, flexible drag space, **Search** and **New conversation** on one line. Use 16px chevrons in 24px targets with a 2px gap. The next three 32px rows contain **Nitra Bot** with its unread count, **Run center** with its live running count, and **More apps**. Use the existing 16px gap between navigation and the list for the divider. Reveal a single 12px chevron on divider hover or keyboard focus. Keep it visible on touch devices. Point down when any group is open (**Collapse all**) and right when all are closed (**Expand all**). Hide the button when there are no groups or the list shows recent conversations. Hover over Run center for the same small cards and actions as the full board. The **More apps** menu opens **Projects** and **Issues**. Pin **Settings**, the companion toggle when available and agent usage in the 40px footer. Clicking **Settings** again returns to Conversations. Global search remains available with Cmd/Ctrl+K and the top search button; use Command+[ and Command+] on macOS or Alt+Left and Alt+Right elsewhere to move through up to 100 destinations per window. Right-click or hold a history button for 400ms to choose from the nearest ten destinations. There is no window-wide application header.
- The conversation filter menu offers Recent and Grouped views. Recent shows a flat list ordered by activity with project or directory context beneath the title. Grouped lists registered projects, cloud environments and independent conversations without duplicating recent rows. A collection can open its project detail separately from expanding its conversation rows.
- Grouped view puts the Nitra project first among registered projects by default. Drag a project heading or focus it and press Alt+Up or Alt+Down to rearrange the groups. Clicking the heading toggles its expansion. Browser and desktop entry points use the order saved in the same application database. Filtered views preserve the positions of hidden projects.
- The sidebar-toolbar compose action is a global **New conversation** entry and starts an independent conversation. The compact popover offers the same action beside conversation search. Project and directory contextual menus provide **New conversation** with their context selected. Choose the primary checkout, an existing worktree or an independent worktree. Opening a draft and sending its first message preserve the navigator's current search and filters.
- Primary navigation destinations (**Projects**, **Issues** and **Settings**) open full-width in the retained main workspace while preserving mounted conversations, drafts and split groups. When returning to **Conversations**, both the split panes and any open right-hand companion tabs reappear intact.
- The right-hand Resource Workspace acts as the **Conversation Companion Panel** beside conversations: file previews, directory trees, Git diffs, and linked Tasks, Issues or project directories opened from inside a conversation open as companion tabs without interrupting the active thread. Tasks support dual-mode execution: planning, triage and acceptance open full-width in the main workspace, while opening a task's conversation or clicking **View in split** launches its active conversations into parallel split panes and docks the Task console beside them as an execution monitor (with one-click switching between companion view and full-page view).

## Pane behavior

The navigator stays mounted when the main pane changes. An open conversation keeps its session identity, reader and draft while showing a project or settings. Conversations support recursive horizontal and vertical splits (up to six panes by default), divider resizing with double-click reset, temporary pane maximization/restoration, pane header drag-and-drop move/swap, and persistence across reloads (see [flexible pane layout](pane-layout.md)). Use **More → Split pane** in conversation headers to split right, down, left or up. Open files and changes from **Working details**. Splitting opens a new conversation draft directly in the new pane, inheriting project/directory context when available or falling back to the default directory. Reopening the app restores the previous layout, while a fresh launch or cleared last pane opens directly into a new conversation draft. Global **New conversation** shortcuts open a standalone draft and preserve remembered pane groups. Sidebar rows and pane-header controls share the six-pane limit and available-space constraints. Dragging a project title within the navigator reorders projects; dragging it onto the canvas opens an independent project-based draft at the chosen edge or center. Invalid edges are disabled, and cancelled or rejected drops preserve the original layout. Closing a pane does not delete its conversation.

### Sidebar modes

The wide sidebar resizes from 220px to 360px. Drag its divider below a 150px target to collapse it immediately, preserving the starting width. From the compact rail, drag to 150–219px to restore that width or to 220px and beyond to set a new width. Drag back across the threshold to switch back immediately. Release to save or press Escape to restore the original mode and width. Divider drags never enter floating mode.

The 60px compact rail occupies a separate 68px column. It contains the macOS window controls at the top. All panes remain rectangular and preserve their split ratios. The floating toolbar reserves no space. Drag its top strip to snap to the top, middle or bottom of either edge. Escape cancels the drag.

The compact rail starts with Bot and Run center, followed by Projects and Issues, then Search, New conversation and Conversations. Agent usage, Settings and layout controls stay at the bottom. Use 36px buttons with 8px corners, 4px between buttons and 12px between groups.

Both the compact rail and floating toolbar keep one Conversations button. Open it to browse named project groups, cloud environments and unbound conversations in the retained list. The button summarizes pending decisions, failures, unread messages and running work across groups. Project icons stay visible in the grouped list when enabled.

The floating toolbar has standard and minimal densities. Minimal keeps New conversation, Conversations, local Run center and More apps. Choose Minimal floating toolbar from More apps to retain it at larger sizes. Agent usage and any displaced actions remain in More apps.

Keep content clear of the toolbar is enabled by default. Toggle it in More apps or the floating sidebar mode menu. It uses existing conversation gutters, then adjusts only the affected reader content and composer. The split tree keeps its bounds. Run center honors the same preference. Both sides keep 48px clear at the top even when content may extend beneath the toolbar.

- Click the crossed-out pin in either fixed sidebar to float it directly.
- Drag upper actions to reorder them. Both toolbars share the saved order and retain hidden actions in that order. Escape cancels reordering. Double-click the fixed divider to switch between wide and compact. Pin or double-click the floating drag strip to return to compact.
- Right-click the pin button or blank sidebar space to choose any available mode.
- Outside editors and terminals, Cmd/Ctrl+B switches between fixed widths or expands a floating toolbar. Cmd/Ctrl+Shift+B toggles floating and restores the last fixed mode.
- When space runs out, the wide sidebar temporarily becomes compact, then floats below 68px of available space. The preferred mode returns when the window can accommodate it.

Both toolbars open the retained conversation list beside the button after a 200ms hover. Leave both surfaces for 250ms to dismiss a preview. Click to keep it open, then click again to close it. Outside interaction, Escape, conversation selection, another toolbar action, movement or window blur dismisses it. Nested controls remain in its interaction scope. Save the preferred mode, last fixed mode, wide width and floating anchor. Keep popover visibility transient.


On a wide window that opens Conversations without a selection, the shared navigator initializes before the empty reader. A conversation link starts restoring its reader alongside the navigator. Resource tabs load on their first visit and stay mounted across tab changes and collapse. Settings uses the retained main page. Project, worktree, Issue and Task navigation does not switch the active conversation, while explicit related-conversation actions open the selected conversation.

## Verification

- Open projects, worktrees and file tabs alongside an unsent conversation draft. Verify that resource navigation and focus mode preserve the draft and split group. Use **Open in main page** and verify Back/Forward restores the exact page and directory.
- Toggle Recent and Grouped with a search and filters applied. Verify the selected project or conversation stays open.
- Reorder project groups, then reload the app and clear any filters. Check the resulting order and the expanded state of each group.
- Switch away from a conversation with a draft and come back. Check the retained draft and split panes.
- Check keyboard access, browser and desktop layouts, and the narrow navigation toggle.
