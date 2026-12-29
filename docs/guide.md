# User guide

Nitra is a desktop and browser app for multi-agent development across repositories and local directories. Conversations keep their own project bindings, execution directory and history.

[Project overview](../README.md) · [Development and packaging](development.md) · [Nitra installation and data](brand/nitra/migration.md)

The interface supports English and Simplified Chinese. It follows the system language by default, using English when the system language is not Chinese. Documentation is maintained in English.

## First use

1. Install the package for your operating system and CPU. See [Installation and upgrades](#installation-and-upgrades).
2. Install Git in the local or WSL execution environment where the repository lives. For conversations, install and authenticate the Codex CLI in that same environment. Verify Git remote authentication in a terminal first.
3. Register an existing repository under Projects.
4. Select **New conversation** from the project. Use the current checkout, select an existing worktree or create an independent worktree from a chosen base.
5. To include more projects or folders, use **Add an additional directory** in the working-directory picker. Review their paths, choose read-only or write access, and send your request.

Codex compatibility depends on the installed CLI protocol. Check the CLI version in Settings and the tested versions in the release notes. An installed CLI alone does not establish protocol compatibility or model access; developers can run the opt-in compatibility check in the development guide.

### Cursor Agent conversations

Install and authenticate Cursor Agent in the environment containing your repository (`cursor-agent login`). In **Settings → Models and permissions**, select **Cursor** as the default agent or configure its model and permissions separately. You can also select Cursor in a new conversation's settings. **Settings → Diagnostics → Cursor Agent** checks the executable, ACP handshake, authentication and session list without sending a model prompt. Set `CURSOR_AGENT_PATH` if the executable is outside the usual search paths.

Nitra uses the credentials Cursor Agent loads at startup. Background discovery, model discovery and diagnostics never start browser login. If Cursor is signed out, run `cursor-agent login` explicitly in a terminal, then refresh Nitra.

Cursor uses the shared conversation UI for streaming messages, images, tool activity, diffs, approvals, structured questions and plan approval. Existing native sessions are discovered through ACP and resumed with their saved context. Pinning, renaming and archive state belong to Nitra. Terminal continuation runs `cursor-agent --resume <session-id>` in the recorded directory.

Nitra creates and retains worktrees independently of Cursor conversations. Cursor and Antigravity do not enforce Nitra's independent per-directory access grants; additional bindings remain reference metadata and a managed read-only primary directory is rejected. Both ACP providers require a local environment and do not synchronize live terminal history. During a Nitra-managed Antigravity turn, type a follow-up and send it to the running agent. Resolve any pending permission first. Cursor does not support this action. When Antigravity advertises fork support, use the conversation menu to copy the complete history into a new conversation with the same working directories. Cursor has no fork action. Cursor supports Agent, Plan and Ask modes; model IDs and options come directly from ACP, and separate reasoning controls appear only when the provider advertises them. Sandbox, Auto-review and Run Everything follow Cursor's own policies; Nitra does not enable Run Everything by default.


### Configure Pi and OpenCode

Install the Pi CLI on the Nitra host. Open **Settings → Models and permissions → Pi & OpenCode API Key**, enter the Pi provider ID (for example, `openai` or `anthropic`) and a literal key, then save. Refresh the available models and select Pi for a new conversation. Saving does not test the key with the provider.

For `openai`, the OpenCode checkbox is selected by default. Saving imports the same key into OpenCode 2 using its local CLI and switches the active OpenAI account to Nitra. Previous Nitra keys are removed after activation. Other accounts remain available. Clear the checkbox to update only Pi. Other providers always update only Pi.

Nitra saves to Pi first. If OpenCode fails, Pi retains the new key. Check that the installed CLI supports `auth export`, `import`, `switch` and `logout`, then retry. Refresh models and start a new conversation to use the selected provider.

Pi stores the key in plain text in `~/.pi/agent/auth.json` or the directory specified by `PI_CODING_AGENT_DIR`. This file is shared with the local Pi CLI. Saving replaces the selected provider’s API key. Manage OAuth, command-based credentials and sign-out in Pi.

## Projects and working directories

A project registers a Git repository. Nitra discovers its existing worktrees through Git. A conversation can use a registered project's current checkout, reuse a worktree, or create an independent worktree for parallel development. Projects can have several conversations using different worktrees.

Select a directory row to inspect it without switching branches. Use the change count to open the file diff, the conversation count to find a linked conversation, or the commit description to inspect the current tip. Drag the horizontal divider to resize the table. Double-click the divider to restore five rows.

In **Git operations**, select the files for a batch. Staging and unstaging affect only selected paths. **Generate message** suggests a subject from the selected names. Review the message and confirm the checkout before committing. If a file has both staged and unstaged edits, stage or unstage it first. Other staged files remain available for the next batch.

Use `--root` to choose where Nitra creates new worktrees. The default is `~/workspaces` in the execution environment. Existing checkouts stay at their saved paths. Creating a worktree keeps the original checkout on its branch.

## Connect an agent over MCP

In the desktop app or local browser, open **Settings → Connections and access → MCP setup**. Install for Codex or Claude Code with one click. Nitra checks for the agent's CLI and registers the server for the current user and Nitra profile. Use **Refresh status** after installing an agent CLI. If a different server already uses the name `nitra`, review that entry in the agent before retrying. Reopen the agent session to load the server and keep Nitra running while you use it.

To register manually, configure the agent on the same host to launch Nitra's Go backend in stdio mode:

```sh
codex mcp add nitra -- /absolute/path/nitra-backend --mcp
claude mcp add --scope user --transport stdio nitra -- /absolute/path/nitra-backend --mcp
```

Use the command for your agent. On macOS, the installed binary is usually `/Applications/Nitra.app/Contents/MacOS/nitra-backend`. Linux DEB packages install it at `/usr/bin/nitra-backend`. For an AppImage, use the path to the AppImage itself. On Windows, use the `nitra-backend.exe` beside `nitra.exe`. From source, build the binary as described in the [development guide](development.md#build-and-check). For other MCP clients, use a stdio server with the same executable and arguments.

The server connects to the running backend for the current user's default data directory. If you run Nitra with a custom profile, add `--data /absolute/path/to/data` after `--mcp` in the agent configuration. On Windows, configure the host-side agent to launch the Windows binary. It can see the saved projects for registered WSL environments and report whether they are connected.

- `list_projects` returns project IDs and environment IDs with optional name filtering.
- `get_project` takes both IDs and returns the project's actual paths, worktrees, branches and Git status. Set `refresh` to `true` to request a scan. When `status_refreshing` is true, query again for the latest result.

Both tools read project metadata, including local paths, from the running profile without opening another listening port.

### Remote MCP over Streamable HTTP (ChatGPT and Cloudflare Tunnel)

To connect a remote MCP client such as ChatGPT, open **Settings → MCP and browser → Remote MCP** on the Nitra host, enter the public HTTPS origin mapped by your Cloudflare Tunnel (for example `https://nitra-mcp.example.com`), choose a loopback port (default `4319`), and save.

- Nitra listens only on `127.0.0.1:<port>` and serves Streamable HTTP at `/mcp` alongside built-in OAuth 2.1 discovery (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`), dynamic client registration (`/oauth/register`), PKCE `S256` authorization (`/oauth/authorize`), and refreshable Bearer tokens (`/oauth/token`).
- Point your Cloudflare Tunnel published application route for that hostname directly to `http://127.0.0.1:<port>` with an empty path, and enter `https://<your-host>/mcp` with **OAuth** authentication in ChatGPT.
- Enter the host pairing code on the OAuth approval page to authorize the client. Rotating the pairing code, revoking tokens, or disabling Remote MCP immediately invalidates all issued tokens.
- Read-only workspace inspection tools are always available to authenticated clients. Delegation, planning, and stop actions follow the Remote MCP management toggles together with the host's Bot project allowlist and edit policy.

## Git status and operations

Conversation and project views show actual branches, modification state and upstream status. Ahead/behind counts use the latest fetched remote information; they are separate from comparisons against a default branch. Automatic checks use cached results, so refresh after external changes when needed.

The Git panel supports fetching branches, branch creation and switching, fast-forward pulls, pushes, merge previews, merges and opening a Git terminal. Fetch a missing remote branch before selecting it as a worktree source. Git operations use the environment's existing credential helper; Nitra does not store Git passwords in application records.

Switching branches and pulling require the relevant working-directory checks to pass. A branch checked out by another worktree cannot be checked out again. A divergent branch is not silently force-updated. Shared directories can affect several conversations. Confirm the shared-directory warning when switching branches and stop any active runs using the directory first.

Absolute file links in a conversation can preview a single file outside the bound directories without adding its parent directory or changing agent access. Relative links use the conversation directory.

Change previews cover working-tree changes, untracked files and staged changes. They are read-only and subject to size and file-type limits: UTF-8 text files (including HTML reports, Markdown, source code and logs) and supported images can be up to 10 MiB each. Git diffs are truncated at 256 KiB. HTML previews show static content and embedded images. On a local Mac, use the file toolbar to reveal the selected file in Finder or open it with the default application even if the preview fails. Use an editor for larger or binary files.

Project actions open the selected working directory in a terminal, VS Code or IntelliJ IDEA. Install the tool first. On Windows, WSL editor actions use the appropriate WSL path. An unavailable directory reports an error.

### Remove a worktree

In Projects, select the worktree and review **Remove worktree**. Removal requires explicit confirmation. Nitra checks saved conversation bindings, active agents and terminals, uncommitted or ignored files, locks and commit retention again before invoking Git. Branches and history remain available. Use the retained branch to create another worktree if needed.

## Conversations

Type `/` at the start of a message to choose an agent mode, insert a command advertised by the connected agent, or open a Nitra action. Selecting a mode updates the next turn. Selecting a native command inserts editable text for you to send. Available items depend on the agent, execution environment and current conversation.

In an idle, saved Codex conversation, the installed CLI protocol determines which native actions are available. Select an action, optionally edit its arguments, then send it without attachments.

- `/compact` asks Codex to compact the current thread.
- `/review` reviews uncommitted changes inline. Supply instructions after the command for a custom review.
- `/goal` shows the current goal. Use `/goal <objective>` to set an active goal, `/goal pause` to pause it, `/goal resume` to continue, or `/goal clear` to remove it. Setting or resuming a goal can start work immediately.

Type `@` at the start of a word to browse projects, worktrees, files and available Codex skills. Type two or more characters to search nested files and indexed messages in the current environment. Selecting a message quotes the displayed excerpt. When supported, Codex also lists enabled installed plugins and MCP resources or URI templates. A plugin inserts its Codex mention. Selecting a file inserts its path, and selecting a worktree opens the directory binding dialog. Use the arrow keys to navigate, Enter or Tab to choose, and Escape to dismiss.

For agents that advertise MCP resource reads, selecting a resource opens a preview dialog. Enter a value for each URI template parameter you want to supply. Blank fields are omitted. Select **Read and preview** to request the resource from the selected server in the current execution environment. Editing a parameter clears the preview. If the agent only advertises resource discovery, selecting an item inserts its reference directly.

Choose **Insert reference only** to add the server and URI, or **Insert preview text** to include the displayed text as a quotation. Neither action sends the message. Escape cancels without changing the draft. The preview shows up to 16 parts, 16 KiB of text and 2 MiB of PNG, JPEG, GIF or WebP images. Binary data stays out of the message. Review the URI and text for sensitive information before sending.

Use **New conversation** in the global navigator to open a draft with **Default directory (no project)** selected. Nitra gives that conversation its own writable directory when you send the first message. The directory picker also lists available project checkouts and worktrees, including projects with no conversations. Select a project name in the grouped navigator to expand or collapse its conversations. Hover over or focus the project row to show **Open project details** and **New conversation**. Use the navigator's filter menu to show or hide project icons and conversation counts independently. In project details, start a conversation from a directory row to select that directory. A saved conversation can have one primary directory and additional projects or ordinary local directories. Project views list conversations associated through bindings or discovered in their worktrees. The global list can combine execution environments.

The conversation header lists directories with branch, access and validation status. Use its add button to confirm a directory's actual path and read or write access. You can also mention one or more registered projects in a message using the composer's `@` picker or their exact names prefixed with `@`. Nitra links those projects as read-only references when you send the message and keeps any access you already configured. Open a directory chip to see changes or adjust the binding. Switch or remove a directory after the active turn ends.

Independent conversations can use the same directory concurrently without a sharing prompt. Agents with write access can change each other’s files. Choose an independent worktree to isolate the checkouts. Read-only and dynamic access depend on the provider and live protocol. Inspect the directory's reported status before sending, and answer an agent's structured access request in the conversation when supported.

### Agent usage

Open **Agent usage** beside Settings in the navigator to see the active execution environment's account quotas. Codex and Antigravity show their quota windows. Cursor shows the account's model pools and any reported on-demand spend directly in the panel. Missing limits remain unknown rather than becoming zero usage. Refresh reads the provider again; a failed refresh retains the last result for the same environment and labels it as stale.

Quota reads use the provider login on the execution host. For a Cursor authentication error, run `cursor-agent login` on that host. For an Antigravity authentication error, run `agy` there and complete sign-in. A DNS or network timeout does not prove the login expired: check that host's DNS, Google/Cursor service connectivity and `HTTPS_PROXY` configuration. Desktop processes inherit their launch environment; restart Nitra after changing proxy environment variables. Quota reads do not initiate interactive login or modify network settings.

### Project memory

Desktop installations with Engram Core make project memory available to managed local Codex conversations whose primary directory belongs to a registered project. Nitra stores memory in its application data for that project, so separate conversations and worktrees of the same project can search the same entries.

In a conversation with write access to its primary directory, start a message with `Remember:` or `/remember` followed by one fact or decision. For example, send `Remember: the release marker is TUNDRAK8X73.` and check that the `memory_save` tool returns an ID. Start a separate conversation for the same project and ask `What is this project's release marker? Search project memory.` Check that `memory_search` returns the same ID. Read-only directory bindings and Plan mode support search. A save applies to one explicit message, and Nitra reuses that message's operation ID on retry.

### Bot

Open **Bot** from the top of the primary sidebar navigation (or press **Alt+Shift+Y**). Unlike ordinary project or unbound conversations, Bot is a single persistent personal development assistant with a continuous timeline across projects, worktrees, conversations, tasks and cached issues.

- **Configurable engine**: Switch between **Codex**, **Antigravity** and **Cursor** (and choose a model) from the assistant header at any time. Changing engines or starting a **New topic** rolls the underlying native thread segment cleanly while preserving the timeline and personal memories.
- **Built-in workspace MCP tools**: Nitra runs a turn-scoped `nitra_assistant` MCP server (`nitra-backend --mcp --assistant`) providing read-only workspace inspection (`list_projects`, `get_project`, `list_sessions`, `get_session_summary`, `search_conversations`, `list_tasks`, `get_task`, `list_issues`) and personal memory tools. Click project, worktree, conversation or task links in replies to open them directly in Nitra.
- **Antigravity permissions** — Bot can grant one-time access to allowlisted tools on its turn-scoped MCP server. Nitra checks the user's request and access settings separately for delegation and memory changes. Bot declines direct command execution, file access and other unlisted tools. Review execution approvals in the project conversation.
- **Personal memory**: Ask Bot explicitly to remember a stable preference. Project defaults apply only to that project and environment. Optional automatic memory saves recognized, successfully verified project checks. Open the **Memory** drawer in the assistant header to search, pin, edit or delete saved memories at any time.

#### Delegate a project conversation

Describe a concrete task such as “Improve the Run Center card layout in Nitra.” A tool-capable Bot can delegate the original message directly. Give an explicit instruction in the opening line of a pasted brief. For a discussion or a prompt review, say so first. Bot can use the preceding reply when you ask it to implement that plan.

Automatic dispatch operates on registered local projects. It checks project names, topic links, the bound project and a small set of feature tags from local README files. When several projects fit, choose one on the card or reply with its name. A tool-less Bot or a remote checkout can use manual delegation.

Open **Bot settings → Task Dispatch** to set an execution agent independently of the Bot engine. Development, review and analysis can override that default. Writes use a separate worktree unless you select an existing directory. A new checkout contains committed files only. Your original changes remain in place. The worktree and branch survive completion, cancellation and errors.

Enable **Confirm before execution** to review the destination and change the execution agent or isolation choice before starting a new task. Cancel on the card to leave the repository untouched. You can also ask “Always use Codex for development”, “Show dispatch preferences” or “Reset dispatch preferences”. An agent named for one request applies only to that request. An unavailable explicit choice requires a new selection.

Investigations require an enforceable read-only profile. Currently Codex supports this mode. For edits, explicitly request a change or select edit mode in the inline delegation card. Expand the target summary to change directory access or the agent. New conversations inherit the selected agent’s default permissions. Continued turns keep the conversation settings. Read-only investigations still restrict full access. Nitra checks the checkout and provider again and retains the conversation's approval flow. Automatic dispatch checks the selected executable and queries provider account or session metadata before creating a checkout. Login, quota and model errors can still occur at startup. Ask to retry a failed dispatch to reuse its verified checkout. Check unknown outcomes in the original conversation before issuing a new request. Use the delegation card to attach local text or images to a single request. Remote attachments are rejected.

The card and Run Center refer to the same run. Open the card to answer questions, review approvals or inspect changes in the regular conversation pane. Closing the pane keeps your Bot draft. A terminal card shows an excerpt of the actual reply. Ask Bot to fix the issue to resume the same conversation, or continue from the card if several conversations match. Each turn has its own result. Starting a **New topic** separates delegation lookups while older results remain in the timeline.

Open the Bot access panel to select allowed projects, the bound project, a default project for Nitra feedback and separate history, delegation, edit and memory settings. A one-time project grant belongs to the next Bot message and its steps. Revoking access affects future retrieval and admission. Previously delivered material remains with the receiving provider. Use the conversation or Run Center menu to associate an existing session with this topic. A link alone never grants write access.

For explicit multi-agent coordination, specify the order and acceptance criteria. Use manual delegation for a group when pre-execution confirmation is enabled. For example, “Let Codex fix the missing key in Example on local main, run the repository tests and then have Codex independently review the changes. If tests fail, allow one repair and repeat verification.” Expand the group in Bot to inspect each run, stop a step or the group, retry or resume. Independent read-only checks can run together. Request an isolated worktree explicitly for a new edit from a clean named branch. Keep or remove it yourself after reviewing the changes.

A successful command requires a matching run record and exit status. An unavailable toolchain, unrecognized command or changed checkout can leave verification incomplete. A review alone cannot certify a test. Inspect the linked evidence and remaining issues before acceptance. Use the references on a card to exclude memory from later requests. Manage saved preferences in the Memory drawer.

After an interruption, Nitra checks stored run receipts. If the outcome is unknown, inspect the original conversation before starting another operation. Nitra never automatically resubmits an uncertain turn.

### Codex Cloud conversations

In the local creation form, choose **Codex Cloud** beside **Chat** and **Terminal**, then select a cloud environment. Nitra lists environments available to the ChatGPT login in the host’s Codex CLI. Send a text message to start the cloud conversation. The **Codex Cloud** group at the top of the grouped conversation list shows conversations accessible in that login and workspace, including conversations started outside Nitra. Open a conversation to read its history or continue in the same cloud workspace. Codex Cloud manages its repositories and permissions. This integration uses the native Cloud preview protocol and supports text messages.

### Voice dictation

Select the microphone button in a conversation to dictate into the current draft. Allow microphone access when prompted. Select **Stop dictation**, review or edit the text, then send it. Existing draft text is retained. Closing the pane stops recording.

Dictation uses the locally installed Codex daemon's V3 WebRTC support and its existing ChatGPT login. Sign in with `codex login` in the user account running Nitra. Codex handles authentication and speech recognition. Audio travels directly from your browser or desktop webview to the Codex voice service. On Linux desktops without WebRTC, Codex's packaged native voice component captures the host microphone and sends the audio. Microphone access in browsers requires localhost or a secure context such as HTTPS. If the installed Codex version or account cannot start voice, the composer displays the error and keeps the draft. Abandoned signaling sessions expire after ten minutes.

### Messages, permissions and questions

New conversations inherit the selected environment’s Codex model and reasoning effort by default. In Settings, use **Models and permissions** to choose a model for future conversations or restore **Use Codex default**. These preferences are stored for each execution environment. Explicit model, effort and working-mode choices apply to the next turn.

For a Nitra-managed Codex conversation, the directory bindings define filesystem access. The Codex app-server must confirm the generated permissions profile before Nitra sends a message. The profile grants read or write access to selected directories and read access to required runtime files. It disables network access and unscoped MCP tools for the managed thread. The provider can request a separately approved directory during a turn. With an older app-server, a setup error keeps the binding available for retry after updating the CLI.

Selecting full access bypasses the managed directory profile and uses Codex's unrestricted filesystem mode without approval prompts. Nitra does not add instructions requiring separate directory approval.

In **Settings → Instructions and enhancements → Agent instructions**, save one application-wide user instruction shared across projects and execution environments. It starts disabled and empty. Disabled or blank instructions add no user guidance. Save changes explicitly; they apply when the next managed Codex turn starts. Clearing and saving removes the user text from the next resumed turn. Active turns, including steering, retain their starting instructions. Native/unmanaged Codex, ACP, Cloud and external terminal entry points do not apply this preference; their native configuration remains in charge. Background title generation, message prediction and voice dictation use their own fixed instructions.

The same settings surface lists all **Nitra enhancements** as read-only full templates with activation conditions. Working habits such as reading `AGENTS.md`, choosing tests or deciding how often to ask are not supplied as default user instructions. Agent-native instructions and repository guidance remain independent.

Open **Context and settings → View agent instructions** in a conversation to inspect the next-turn preview and the exact text captured at provider calls. Preview does not start a thread or issue a memory grant. Actual calls show user and Nitra fragments separately, their destinations, task input, requested configuration and whether the server accepted the call. Server acceptance does not prove model compliance. Records are bounded to the most recent 128 prompt calls per execution environment in the current backend process; restarting clears them. Existing history is neither scanned nor reconstructed. The viewer does not include provider-native system prompts, audio, images, MCP credentials or agent-loaded files.

Antigravity keeps its existing native primary-directory execution. Its directory binding view shows that independent directory permissions are unavailable. Use Codex for managed multi-directory execution. Claude Code, Cursor and other installed CLIs can be used through their own native terminal integration and permission controls.

Saved model selections are checked against the current model catalog. If a selected model is no longer listed, change it in the conversation or restore the Codex default in Settings. Saved preferences remain editable when model discovery fails, so you can reset them while the CLI is offline. A model appearing in the catalog does not prove account access; an actual model request can still fail.

Enter sends by default. Change the shortcut in Settings to send with Ctrl+Enter or Command+Enter. While a Nitra-managed turn is running, sending additional input steers that turn. Stop is a separate action. If the turn has ended, send the text as a new turn. An uncertain delivery result is not automatically resent; inspect history before retrying.

When Codex CLI and Nitra connect to the same shared daemon, you can leave the CLI open and continue an idle conversation in either interface. No terminal handoff or exit is required. Wait for a running turn or pending confirmation to finish before continuing from another interface. A separate Codex desktop app-server can still retain the conversation's writer lock. Nitra uses the default CLI backend and preserves your draft when that lock prevents continuation. You can continue in the original client or retry in Nitra after the original backend releases the lock.

After a successful Codex reply, an empty message box may show a gray suggestion for your next prompt. Press **Tab** to turn it into a draft you can edit, then send it yourself. Press **Esc** to ignore it. Your own text takes priority. Suggestions work in both desktop and browser views; Codex versions without a prediction endpoint use a separate temporary, tool-free generation request. Unavailable generation and empty results simply show no suggestion. The request uses the selected environment's Codex connection and may consume model usage.

Permission requests and structured questions appear within the conversation. Some asynchronous questions remain answerable after the current turn ends. Pending answers and the normal message draft are stored separately so answering a question does not discard the message you were composing.

Closing a panel, switching pages or leaving the application does not stop a running conversation. Reopening it restores the shared controller and saved draft. A backend restart does not promise restoration of every in-memory running operation; check the reported state and history.

### Attachments and file previews

Paste, drop or select files in the composer. Supported image formats are PNG, JPEG, GIF and WebP. A message can include up to four images, at most 4 MiB each and 8 MiB in total. Other attachments are limited to 8 MiB each and saved in the selected environment; Codex receives their paths. Parsing a PDF, office file or archive depends on the tools available there.

Draft attachments can be removed before sending and restored with a saved draft. Local image and file previews are served through authenticated, session-scoped APIs. Missing, binary, oversized or out-of-scope files produce an explanation instead of direct access to arbitrary local paths.

Conversation management includes renaming, local pinning, native Codex archive/restore and branching from loaded history. Branching a conversation retains its directory context and does not create a Git worktree. The backend attempts a topic title once from the first accepted input, using an additional model request; see [title behavior](session-titles.md).

## Navigation, panes and embedded terminals

Drag the right divider to resize the docked sidebar between 220px and 360px. It stops at its maximum. Drag left below a raw 150px target and release, double-click the divider, or press Cmd/Ctrl+B outside an editor or terminal to switch to the compact rail. Escape cancels a resize. The switch preserves the width from the beginning of the drag. The floating toolbar occupies no layout width and starts 12px from the left, vertically centered. Drag its blank top strip and release to snap to the top, middle or bottom of the left or right edge. Escape cancels the drag. The toolbar stays floating and remembers its anchor across window resizing and restarts. Use **Conversations** on the compact rail or floating toolbar to open the full list with project names, cloud environments and unbound conversations. The list flips left at the right edge and scrolls internally. Outside interaction, focus leaving the interaction scope, Escape, conversation selection, another toolbar action, a toolbar drag or window blur dismisses the list. Nested menus and dialogs remain inside the interaction scope. Pin returns to compact mode. Drag upper buttons to reorder them across both toolbars. Escape cancels the move. Settings and layout controls stay fixed. Layout mode, docked width, toolbar position and button order persist locally; legacy expanded maps to docked and collapsed/floating maps to floating, with the list initially closed.

Use **All features** beside **Nitra Assistant** to open Projects, Issues or Tasks. Settings stays in the footer. Search and group by project, or switch to Recent to see the latest conversations across environments. When a fixed list would crowd the panes, the list floats over the workspace. Conversations support recursive horizontal and vertical split panes (up to six panes by default).

The new-conversation entry also offers a terminal mode. Choose an available directory and an installed shell or CLI, such as Codex, Claude Code, Gemini CLI or OpenCode, or supply a custom executable and JSON argument array. These tools use their own authentication and permission prompts. When resuming a managed conversation in the native Codex terminal, confirm that native Codex will control access. The selected directory and conversation history remain available.

Switching pages or closing a terminal view leaves its process running. Reconnect from the existing-terminal list, or explicitly end the process to stop it and its children. The backend owns terminal processes and retains a bounded output buffer; stopping or restarting the backend ends those processes and does not restore them afterward.

### Run center

Open **Run center** beside **All features** in the local workspace. The sidebar shows the running count. Hover for requests and failures. The board covers conversations and tasks across connected environments. Each large card shows the latest three finished steps, including failures, with the current action below them. The timer shows the current request's wait, elapsed runtime or recorded duration.

Select a card or press Enter to open its turn in the conversation. Nitra focuses an existing pane when available. On a wide screen the board can stay alongside the conversation. On a narrow screen, reopen **Run center** to return to your filters and selection. Drag a card to a split target to open it there. File, subagent, preview and request controls act independently.

Use **Display options** to filter by project, environment, agent or state, choose a card size, group cards and change their order. Drag within a group or use the card menu to move one position. Pinned cards stay ahead of other cards. Filtering preserves the relative order of hidden cards. Press `j` to visit pending items and results, and Escape to dismiss a menu or close a request. Expand a delegation below its row to work with individual conversations. Expand internal agents inside a card to inspect read-only activity. Select conversations for Nitra Bot or open the Bot button below the board.

**Ask Bot** queries runs within Bot's existing access. Its tool calls are read-only. Click a reference or a conversation link in a reply to locate the run. Minimizing Bot preserves your draft and references. For follow-up instructions, choose **Reply to agent** or **Forward to agents** and review the recipients, projects, environments and skipped conversations before confirming. Each recipient must still support input on the selected turn. Only failed deliveries can be retried. Handle approvals and questions on their own cards.

Check the requested scope before granting access. When Nitra cannot safely display the scope, granting access is disabled. Stop and retry require confirmation. Retry resends the original plain text and can repeat previous operations. It requires an eligible failed turn still in memory with matching directory and permission settings.

Expand an execution block to see its steps in order. Expand a step for its available command, output and exit status. The compact result shows the final outcome, duration and available verification evidence. Select an unresolved check to reveal its step. A successful retry of the same check replaces its earlier failure in the result. Both attempts remain in the transcript. Opening a file shows its current contents, which may differ from the recorded patch.

For completed turns with terminal commands, Nitra compares directory snapshots taken before and after the turn. Text diffs and line counts reflect the net edits during the turn, including changes to files that already had uncommitted edits. The preview omits unchanged lines. Binary files and files without a complete text snapshot may lack counts. Large patches can exceed the preview limit while retaining their counts. Concurrent writes in the same directory can appear in this comparison. Use independent worktrees to isolate simultaneous edits.

Ordinary turns finish automatically. **Pending** holds permission requests, questions, unresolved failures and explicit manual reviews. Ignoring an error clears that reminder while preserving the outcome. For manual reviews, **Accept changes** records a decision for this turn only. **Continue editing** focuses the existing draft. A follow-up requests changes once the server admits the new turn.

**Recently finished** keeps unread results for 24 hours and read results for 30 minutes after first viewing, up to 24 hours after completion. Stopped runs stay for 10 minutes. Late acceptance grants 30 minutes. Pin a specific run to keep it visible. Removing a card leaves the result and its read state intact.

Open **Run history** near search to filter by outcome or unread status and search by task, conversation or project. Select a result to jump to its turn. Each visible result is marked read separately in a focused window. You can mark a run unread or pin it back to the board. A new message in a historical conversation starts a new turn. Older results can have limited previews. Raw logs and retry inputs expire with the live session cache. **While away** compares snapshots when this tab becomes visible again.

After a computer restart, Nitra moves unfinished local runs from the previous boot to **Run history** as **Interrupted**. It keeps the conversation and never resends the request. Check the conversation and working directory before continuing. Restarting Nitra alone does not establish that a run stopped. Cloud and remote runs are independent of the local boot time.

### Background tasks

Open **Background services** in **Run center** to see tracked processes and conversation terminals, including exited entries and processes without listening ports. Select a tracked process to inspect its PID, view available logs, open its conversation or stop tracking it. **Untrack** leaves the process running. Only active services contribute to the count. Exited services and their available logs remain in history. Open **Logs** to search the latest output, pause following or copy filtered lines. On macOS and Linux preview links use known local TCP listeners. A listener alone does not establish protocol or service health.

On macOS and Linux, managed local Codex turns receive instructions to report the PID when starting a long-running background service or job. A successful live shell command ending in `& echo "NITRA_BACKGROUND_PID=$!"` can register the process directly in its conversation. The same detection works for local ACP agents that report the command and result, including `& echo $!` with just the PID on stdout. Nitra checks the process owner, start time and working directory against the conversation before saving it. History replay never registers processes. If the agent does not report a PID, or the process changes directories outside the conversation, use manual tracking.

In a local conversation, **Background tasks** appears above the composer when there are running terminals or tracked processes. Open a disconnected terminal to reconnect. On macOS and Linux, choose **More conversation actions → Track process**, then enter the PID of an existing process owned by your user and optionally give it a name. Choose **Track process** to save a read-only reference in that conversation. Untracking leaves the process running. Nitra checks the PID, start time and executable on refresh. Exited entries stay visible until you untrack them.

If stdout or stderr is redirected to a user-owned regular `.log` file at registration, **Logs** shows the latest 32 KiB. When the final line is JSON with integer `advanced` and `batch_size` fields, the tray also shows batch progress. If the file is replaced, untrack and register the running process again to detect its new output. The tray refreshes every three seconds while expanded and every fifteen seconds while collapsed.

Project collections retain their execution environment. A folder opens to indicate the selected project. Cloud and inbox icons identify Codex Cloud and unbound conversations.

## Issues and task execution

Configure GitHub, Linear or a trusted local provider in **Settings → Issue
Sources**. Add a connection, validate it, select repositories, teams or projects,
and synchronize. The Issues page reads the local cache and keeps the tracker's
original status visible. A connection's remote-write permission is separate from
read/synchronization permission. No built-in provider is authorized by default.

Create a Task from an Issue, from a project or conversation, or directly from
Tasks. Add the objective, acceptance criteria and a project. Select the original
checkout, link an existing worktree or prepare a dedicated one. Assign an agent,
then start execution or request a proposed plan. Review and explicitly confirm
AI proposals before applying their subtasks. Prerequisites must complete before
dependent execution starts.

Task and Issue details open as independent resource tabs. They preserve the
current conversation and its unsent draft. Use **Open conversation** to navigate
explicitly to a task's agent interaction. The task console separates Overview,
Plan, Context and Results. If a source requirement changes, Context keeps the
saved version and offers an explicit refresh; previous runs retain their version
references.

An agent finishing a run does not complete a Task. Review artifacts and evidence,
then record acceptance. Preview delivery, select the linked Issues and confirm
the actual comments and optional state changes before sending. Failed delivery
can be inspected and retried independently. Interrupted or uncertain operations
require inspecting their conversation or remote outcome before another attempt.
Tasks archive their history without deleting projects, worktrees or
conversations. See [the architecture and configuration guide](issue-tasks.md).

## Execution environments and WSL

Local projects do not require WSL. On Windows, connect a distribution and Linux user from Settings to work in WSL. Nitra deploys its bundled helper and communicates through private stdin/stdout JSONL; no SSH server or listening WSL port is required.

Use Windows paths for local repositories and Linux paths for WSL repositories. Do not register a WSL repository through a `\\wsl.localhost` path as a local Windows project. A conversation runs in one execution environment. Use separate conversations for repositories in different environments.

WSL project and conversation metadata is held in a separate environment database under the Windows application's data directory. Git and file operations execute inside WSL. Connecting can optionally import an existing WSL user's records into an empty environment database. Import preserves repository and worktree paths and does not establish ongoing synchronization with the old database.

Disconnected environments retain their locally stored project registrations. Reconnect them in Settings. For an operation reported as uncertain, refresh the directory or conversation before retrying.

## Appearance

### Appearance

Open **Settings → Appearance and layout → Appearance**. Choose Light, Dark or Follow system, then choose Graphite, Classic blue, Classic indigo or Nitra Mint. Follow system reacts to operating system changes while Nitra is open. Changing the mode keeps the accent and tint settings.

Turn on **Tint sidebar background** to add a hint of the accent to the sidebar and secondary tools. The conversation, file and terminal reading surfaces stay neutral. The interaction preview shows how hover, press, selection and inactive selection differ.

Changes apply immediately and save automatically to the application database, across environments and backend port changes. A failed save restores the last saved appearance. **Reset to default** restores Light and Graphite with tint off, leaving language, layout, shortcuts and agent preferences intact. Existing Mint and Classic indigo installations keep a tinted light interface. Existing Light, Dark and Follow system installations keep their mode with Classic blue and tint off.

## Interface language

Open Settings and choose Follow system, English or Simplified Chinese under Interface language. Choose **Apply and reload** to reload the application in the selected language. The choice is stored in the local application database, applies across execution environments and survives backend port changes and restarts.

Before reloading, Nitra waits for open conversation drafts to be saved. If a draft cannot be saved, the page remains open and explains the failure. Background conversations and terminal processes continue during the UI reload. Save other unfinished settings before applying a language change.

Application labels, conversation controls, accessibility labels, date formatting and desktop menus follow this setting. User-selected names, conversation messages, file contents and terminal output remain unchanged. Details returned by underlying tools or the operating system may retain their original language.

## Settings and diagnostics

Settings manages execution environments, agent preferences, terminal tools and the optional daily default-branch update configuration. Terminal actions share the configured tool. macOS defaults to Terminal; other options depend on the execution platform and installed tools.

In **Settings → Models and permissions**, select the execution environment and agent before changing the model, response speed, reasoning effort or permissions. Changes save automatically and apply only to new conversations. Existing conversations can override their own settings. Larger reasoning-effort catalogs use a dropdown. Failed default changes retain your choices and offer **Retry save**, including after switching agents or environments. Under **Settings → Conversations**, automatic title settings apply to new conversations in the selected environment; the send shortcut applies throughout the application, including open conversations.

In **Settings → Codex installation diagnostics**, check the local host or a registered WSL user. Choose **Install Codex CLI** to install the latest stable release with the OpenAI installer. **Upgrade Codex CLI** uses the detected standalone installation, npm package or Homebrew cask. Use the original installation method for other distributions.

After installation or upgrade, Nitra verifies the CLI version, starts the shared daemon in the same environment and checks that it can read the conversation list. The diagnostic report refreshes after the operation and shows authentication configuration, session-list access and shared daemon status. Nitra detects changes to the selected CLI installation on the next model or history query and automatically replaces its metadata query process. This also applies to CLI upgrades performed outside Nitra. Reopen the conversation settings to refresh the model list; restarting Nitra is unnecessary. Queries already in progress finish on their original process before it exits. Active conversations and terminals keep their independent shared-daemon connections; Nitra does not force-restart that daemon. See the [official Codex CLI installation guide](https://developers.openai.com/codex/cli).

The check buttons run read-only diagnostics and do not start or restart the shared daemon. A missing or refused control socket is reported as a warning with startup guidance, including when a stale socket symlink remains after its temporary target disappears. The first message attempts to start the daemon. To inspect a startup failure directly, run `codex app-server daemon start` in that execution environment; upgrading the CLI is not required solely because the daemon is stopped.

## Browser access

### Background mode

Open **Settings → Remote access** on the host. Enable **Background mode** to keep an idle Core available when the desktop client exits. Closing a window or quitting the client leaves active agent work running. When background mode is off, quitting an idle desktop client normally stops its own Core. A service launched with `serve` stays running independently. Reopen the same build and profile to reconnect.

Use the stop button in a conversation to interrupt one turn. **Stop service** affects the entire profile. Cancel the confirmation to keep active work running. Finish Git operations before stopping. After an unexpected shutdown, check interrupted runs in history and review project changes before continuing. A provider may require a new turn.

### Headless quick start

Use the standalone Go executable or the matching desktop sidecar (`nitra-backend`). The examples use `nitra` for the Go executable. Install Git and authenticate a [supported agent CLI](../README.md#supported-agents) as the OS user who will run the service. Its executable must be on that user's PATH. The embedded UI requires no Node.js, Tauri or display server at runtime.

```bash
nitra --version
nitra serve --host 127.0.0.1 --port 8765
```

Keep this process running, or supervise it as that same OS user. From another terminal on the host run the following commands. Skip registration if your repository is already in this profile.

```bash
nitra status
nitra register --path /path/to/existing/git/repo
nitra pair
```

Open `http://127.0.0.1:8765` on the host and enter the code. Run Center opens first. Select **New conversation**, choose an existing project and checkout or leave the project empty, then choose the agent and send a message. Return to Run Center to open a waiting card, check the exact operation and answer or decline. Browser controls use the host's local execution environment. Use the desktop for terminal, filesystem, project administration and Git tools.

### Device pairing

For a desktop-owned Core enable **Allow web access** in **Settings → Remote access**. The default Web port is `4318`. The saved listener preference is restored at startup. Generate a fresh code in Settings or run `nitra pair` for each device. A code lasts five minutes, allows five attempts and works once. Generating a new code replaces any unused one. Never send a code in a URL or capture it in logs.

Sign out from the browser toolbar, or revoke access from the host. Sessions expire after 24 hours. Restarting Core, changing the port or disabling Web access ends sessions. Revocation disconnects event streams and leaves running agents intact.

```bash
nitra devices
nitra revoke --device DEVICE_ID
nitra revoke --device '*'
```

### Remote access and security

A paired device can read conversation history, direct agents, approve operations and change files with the host user's authority. Use a private OS account and a dedicated HTTPS origin. Trust only your own devices and administrators. The desktop loopback API provides extensive local access. **Never publish the desktop URL from service discovery, the data directory, or a forwarded local desktop port.**

For a phone, use a local TLS terminator such as Tailscale Serve, a Cloudflare Tunnel with access controls, or an HTTPS reverse proxy. Set the exact external origin without a trailing slash. Both listeners stay on loopback. Only forward the Web port. For example, with a trusted certificate and a hostname reachable by your device, start Core with:

```bash
nitra serve --port 8765 --public-origin https://nitra.example.org
```

A matching nginx location inside that HTTPS virtual host is:

```nginx
location / {
    proxy_pass http://127.0.0.1:8765;
    proxy_set_header Host $http_host;
    proxy_buffering off;
    proxy_cache off;
    proxy_read_timeout 120s;
}
```

Restrict access at the network edge. Redirect plain HTTP to HTTPS without forwarding requests. Preserve the browser's Host (including nonstandard ports), Origin and cookies. Disable request-body and cookie logging. Nitra ignores forwarded identity and origin headers. In proxy mode use the HTTPS URL even on the host. Open it on your phone, run `nitra pair` locally and enter the code on the phone. Direct LAN HTTP access from older versions has been removed. Old reusable codes no longer work.

### Configuration and troubleshooting

Pass `--config /path/to/nitra.json` to each subcommand, or use `--data` consistently. Flags override JSON. Use absolute paths. Example:

```json
{
  "data": "/home/dev/.local/share/nitra",
  "root": "/home/dev/workspaces",
  "host": "127.0.0.1",
  "port": 8765,
  "read_only_sessions": false
}
```

Add `"public_origin": "https://nitra.example.org"` for the proxy above. The foreground listener overrides desktop listener preferences for this process. `nitra status` checks authenticated health and reports the local instance. `nitra stop` refuses to interrupt active work. Use `nitra stop --force` only after reviewing the impact. SIGINT and SIGTERM also request shutdown. Foreground startup information goes to stdout and diagnostics may appear on stderr.

- **Profile locked or version mismatch** — Check status with the same data path. Use the running desktop's settings or stop the old build safely before changing versions. Keep the lock file in place.
- **Port in use** — Choose another port between 1024 and 65535 and update your proxy.
- **Sign-in fails** — Check the exact HTTPS origin and Host, generate a new code, or revoke unused devices if the 64-session limit is reached.
- **Missing projects or agents** — Verify the OS account, data path, CLI login and PATH. Check the agent's own session files before retrying an interrupted task.
- **Delayed updates** — Disable proxy buffering and caching, then reopen Run Center. Refreshing the browser leaves the turn running.

## Data, backups and shutdown

| Item | Default location |
| --- | --- |
| Windows application data | `%LOCALAPPDATA%\nitra-data` |
| macOS and Linux application data | `~/.local/share/nitra` |
| New worktrees | `~/workspaces` in the execution environment |
| Backend log | `desktop.log` in the application data directory |

Nitra uses its own profile and opens `nitra.db` without importing other profiles. See the [migration guide](brand/nitra/migration.md).

See [Background mode](#background-mode) for window and service behavior. Desktop hosts also accept `--stop` and `--data`:

```bash
# macOS example
"/Applications/Nitra.app/Contents/MacOS/nitra" --stop
"/Applications/Nitra.app/Contents/MacOS/nitra" --stop --data /path/to/data
```

On Windows use the installed `nitra.exe`; for a DEB installation use `nitra`. Stop each custom-data instance separately. Do not delete `service.json` or kill Git to bypass a shutdown conflict.

After stopping the relevant backends, copy the entire application data directory for a backup. Back up repositories, worktrees, Codex history and authentication configuration separately. Application metadata export is not a complete filesystem backup. `service.json` contains instance discovery and authentication information. `browser-access.json` stores Web listener preferences. Legacy copies may still contain an obsolete pairing code. Keep both files private.

## Installation and upgrades

Download an artifact built for the correct target from the specific release. These are the configured build targets, not a guarantee that every target has a published or verified package:

| Platform | Package | Runtime notes |
| --- | --- | --- |
| macOS Apple Silicon / Intel | DMG for the matching CPU | macOS 12 or later |
| Windows x64 | NSIS `-setup.exe` | Windows 10/11 and WebView2; the installer can download WebView2 |
| Linux x64 | DEB / AppImage | DEB builds use Ubuntu 22.04; WebKitGTK 4.1 is required; AppImage may require FUSE 2 |

GitHub Actions downloads wrap these files in a ZIP archive. Extract it, then open
the `.dmg` or `-setup.exe`, install the `.deb`, or run the `.AppImage` as described
below. The ZIP itself is not an installer. On Windows, `nitra-upgrade.exe` is a
helper used by `Upgrade.cmd`; use the file ending in `-setup.exe` for a new install.
GitHub's **Code → Download ZIP** and **Source code** archives contain source files,
not a built application. Direct installer downloads require separately published
release assets; a successful Actions run alone does not publish a GitHub Release.

Install Git and, for conversations, the Codex CLI separately. Installed Nitra packages do not require the Go, Rust or Node.js build toolchains. A CLI's own installation method may have separate requirements.

- **macOS:** open the matching DMG and copy `Nitra.app` to `/Applications` or `~/Applications`. Before replacement or removal, quit and stop the backend. Remove the application bundle to uninstall.
- **Windows:** run the per-user installer. New installations default to `%LOCALAPPDATA%\Nitra`; data is stored in `%LOCALAPPDATA%\nitra-data`. For a backed-up upgrade, extract the complete release directory and run `Upgrade.cmd`. It verifies checksums, stops the default backend, backs up application data and installed files, and installs the new version. Custom-data backends must be stopped separately. Use the registered uninstaller to remove the app.
- **Linux DEB:** install with `sudo apt install ./nitra_<version>_x86_64-unknown-linux-gnu.deb`. Stop the backend before upgrading or removing with `sudo apt remove nitra`. Maintenance scripts refuse replacement while installed host/backend processes remain active.
- **Linux AppImage:** store it in a stable location, make it executable with `chmod +x`, and run it. Stop the backend before replacing or deleting it. It does not automatically register a launcher or a systemd service.

Uninstalling does not remove worktrees, repositories or application data. Read the [migration guide](brand/nitra/migration.md) before replacing an older Nitra installation.

Release directories include `SHA256SUMS` and source information in `release.json`. Check file integrity with `sha256sum -c SHA256SUMS` on Linux, `shasum -a 256 -c SHA256SUMS` on macOS, or `Get-FileHash -Algorithm SHA256` on Windows. Checksums do not establish publisher identity; check the release's stated signing and notarization status.

Nitra does not currently provide an in-app automatic updater. Use an installer or replace the application after a safe shutdown.
