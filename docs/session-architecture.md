# Sessions, projects and worktrees

A project registers a repository. Git tracks its checkouts, branches and worktrees. A session records a native agent conversation. A directory binding connects a session to an actual execution directory, optionally associated with a registered project. A session can have one primary binding and any supported additional bindings, or start without a project.

## Identity and storage

An execution environment owns its SQLite store and provider connections. The frontend routes calls and stores drafts by environment and native session identity. A project belongs to one environment. Its related conversations include explicit project bindings and saved conversations discovered in its worktrees.

| Table | Responsibility |
| --- | --- |
| `projects` | Repository registration, path and Git common directory |
| `sessions` | Native session index, working directory, provider, title, permission selection and managed-context marker |
| `session_project_bindings` | Directory identity, optional project, selected role, intended access and recorded branch |
| `session_organization` | Pins and archive state |
| `conversation_create_requests` | Durable creation identifiers and resulting session IDs |
| `conversation_drafts` | Draft text, attachments, settings, reading state and question drafts |
| `conversation_async_answers` | Receipts for asynchronous questions |
| `conversation_input_requests` | Durable receipts for ordinary turns, steering and cloud input |
| `codex_cloud_sessions` | Native cloud thread link, account scope, environment label and model |
| `migration_recovery` | Historical source records and migration exceptions |

Directory identity uses normalized paths resolved in the execution environment. SQLite prevents duplicate directory bindings and more than one primary binding per session. Several sessions can bind the same worktree. A project deletion clears its registration reference in saved bindings, preserving their directories. A session deletion cascades its binding records, while Git retains its worktrees. Provider storage owns the full native conversation history, and the search database caches visible message text.

### Conversation search

Opening global search starts an environment-owned background indexer. It discovers
native conversations, including unopened and archived Codex threads, through the
existing provider catalogs. Discovery repeats every minute while the backend is
running. Completed Nitra turns wake the indexer and invalidate their saved revision.
Other clients' changes are detected through provider timestamps, with a ten-minute
refresh fallback for unchanged timestamps. Optional providers must expose readable
history through their supported protocol. Remote ACP history retains its existing
availability limits.

Each environment's data directory contains a rebuildable `conversation-search.db`
beside `nitra.db`. WSL environment databases remain in the host-side
`environments/<id>` directory. The search database holds visible user and assistant
message text, native/display message identities, account ownership, and indexing
checkpoints. FTS5 uses an external-content trigram index over the message table
and a contentless short-term index containing distinct encoded Unicode characters
and adjacent character pairs. Literal substring matching supports Chinese and
English. Terms of three or more Unicode characters use trigram candidates.
Single-character and two-character terms, including `权` and `权限`, use the
short-term index. Whitespace-separated terms must all occur in the same message.
Message inserts, updates and deletions synchronize both indexes transactionally.
Existing search databases backfill the short-term index directly from cached
message bodies in an atomic schema migration, preserving active snapshots and
pagination checkpoints.

History pages and their continuation cursor commit together. New generations stay
hidden until all pages finish, then replace the previous searchable snapshot in
one transaction. Failed refreshes retain the previous snapshot and retry after a
minute. A manual search retry clears the visible sources' retry delay. ACP replay
preserves complete visible message text for indexing and replaces a whole session
snapshot because message identities can be synthesized from replay order.

Queries filter against current metadata and verified cloud account identity before
applying the result limit. A removed metadata record is immediately excluded from
results and its cached text is removed on the next sweep. Results return bounded
plain-text excerpts and message identities. Selecting a result uses the shared
conversation reader and loads older history until the matching message is found.
Provider availability still governs opening the original history. Closing Nitra
cancels and joins the indexer before releasing its database and provider pool.

Directory, branch and filename search uses `GET /api/sessions/search/resources?q=...`.
Each execution environment enumerates registered repositories and their actual Git
worktrees, reuses the Git overview's branch reader, and validates saved conversation
directory bindings through the existing file-browser rules. Repeated bindings share
validation within a request. File inventories use Git's tracked and non-ignored
untracked paths. Plain directories use scoped directory browsing. Search reads path
metadata, and the file-preview endpoint validates the selected file when opened.
Symlinks and Git-private metadata are excluded. Each resource kind returns at most
50 matches. Plain-directory traversal is bounded to 1,000 directories, and requests
have a ten-second deadline. Partial and truncated responses retain available matches.

The recorded branch supports drift checks. The API obtains current branch, change state and worktree identity from Git. Directory validation reports missing or replaced paths. Access selection records user intent. A running provider turn can report which access is in effect in addition to that selection.

## Runtime

Creation validates the directory, registered-project membership and model selection, then saves a durable request receipt. Identical retries can reuse the resulting session. A different payload requires a new request identifier. A persisted uncertain result must be inspected before starting another creation. Ordinary turns reserve a local receipt immediately before sending the prompt. A retry after restart checks that receipt before connecting to a provider.

ACP session creation uses the existing 90-second startup budget, including the protocol handshake. Antigravity can initialize its backend, authenticate and fetch cloud model information during `session/new`, after the handshake has already succeeded. Do not impose a shorter per-call deadline on that mutation. Shutdown still cancels startup. When Antigravity times out during creation, the upstream session may exist, but Nitra has not sent the first prompt. Nitra records the timeout with the creation receipt. If the POST response is lost, the composer reads the receipt by request ID without resending. An unavailable receipt leaves delivery unconfirmed.

Control locks serialize operations on one session or creation identity. Branch
switch and worktree removal take the cleanup gate while revalidating occupancy,
bindings and reviewed paths. Worktree creation holds the repository lock and a
claim on its destination. Chat, binding and terminal admission reject a
destination while Git is creating it. Independent repositories may create
checkouts concurrently, including beneath a shared parent directory.

The ordering for Git mutations is the Git activity gate, repository lock, and
the applicable checkout claim or cleanup gates. Destructive operations obtain
the embedded terminal gate before the session cleanup gate. Session operations
take the cleanup gate and their control key before directory admission and the
runtime registry. Registry scans acquire a run mutex only after acquiring the
registry mutex. Provider validation and file snapshots for directory approvals
run outside the registry mutex. Approval rechecks the run and approval IDs
before committing a reply.

Independent conversations can run in identical or overlapping directories
without an occupancy check or sharing confirmation. Directory admission still
prevents starts and binding changes during Git checkout mutations. Agent access
requests retain the ordinary directory permission approval. The legacy
`allow_shared` request fields are accepted for compatibility and have no effect
on conversation directory admission.

The runtime tracks provider workers until cleanup completes, including workers
whose prediction is cancelled by a later turn. A Codex stop received during an
unacknowledged start waits for the native turn identity before interrupting.
Provider completion can win a race with interruption. Completed runs have a
ten-minute retention window, evaluated on lookup and completion, with an upper
bound of 64 runs and a 32 MiB estimated display budget per environment. Durable
history stays available through the provider after display eviction.

Live SSE readers share immutable encodings per run and receive a broadcast on
state changes. Delivery coalesces updates within 100 ms and isolates slow
readers with per-write deadlines. A new stream starts with the current state.
Async answer writes invalidate live display state, with one status query for
the session per published snapshot containing questions. The media projection
generates session-scoped references and retries transient cache writes
independently of the turn revision. Files are read and validated by the media
endpoint when requested.


Native runtime events describe actual tool execution. Git status and file snapshots describe the directory's current state and observed changes over a turn. Existing changes, changes observed during the turn, and changes supported by direct tool evidence have separate meanings.

Model and permission defaults are stored per execution environment under `conversation_defaults:v1`. Explicit conversation settings override those defaults. Active turns retain the settings they started with. Providers advertise supported directory and approval features. When a feature requires a newer provider protocol or a subsequent turn, the UI reports that state.

Agent instructions have two owners: optional user text and read-only Nitra feature instructions. `internal/agentprompt` owns the feature catalog and renders conversation plans. The application-wide `agent_instructions:v1` setting lives in the primary store; environment session services share its reader. Saves compare revisions in a transaction and reject stale edits. This preference is separate from environment/provider model defaults.

Managed Codex creation and resume replace Nitra-owned developer instructions with a plan built from the latest saved user revision and active thread features. Disabled or whitespace-only user text produces no user fragment. Provider adapters preserve native contexts they do not own. Feature-only background tasks never receive the user conversation plan. Attachment explanations are rendered by the backend catalog, not authored by frontend upload adapters.

The Codex prompt-call observer captures the same immutable text passed to the provider, including separate thread instructions and per-turn application context. It associates temporary title and prediction work with the originating conversation and labels voice independently. The bounded inspector is process-local and has no history migration or persistent snapshot schema. Its allowlist excludes image/audio data, transport credentials and MCP environments. Preview only reads saved settings and bindings; it never creates a conversation, loads a native thread or activates a tool grant.


Managed Codex threads require named filesystem profiles and confirmation from the app-server. Nitra checks the returned profile identity before passing text to the turn and updates the profile when resuming with changed bindings. Native directory requests are validated and shown for approval. A confirmed provider receipt governs effective access for the active turn. The persisted binding is revalidated and used to configure future turns. An unmanaged native conversation can continue under its native defaults until its directory context is explicitly adopted.

Antigravity and Cursor ACP sessions retain their native primary-directory workflow. The UI shows when independent permissions or additional directories are unsupported. External terminal agents own their own authentication and sandbox. Managed Codex resume through a native terminal requires explicit acknowledgement of that execution mode.

The shared conversation controller preserves drafts and paginates history. Codex steers with `turn/steer`. Antigravity sends another `session/prompt` over the active connection. The original run owns the event stream and keeps the connection until all prompt calls settle. A durable request ID and the active run and turn IDs protect retries. Pending structured questions can be answered without clearing the composer draft. Closing or switching panes releases UI observers while the managed run continues.

Codex CLI and Nitra can continue the same idle thread through their shared daemon. Keeping a terminal open does not reserve the next turn and does not require a handoff. Before sending, Nitra checks the daemon's runtime status and rechecks it after preparing settings and directory snapshots. Running and waiting turns remain with the client handling them. A managed terminal relay also gates pending startup/turn requests and prevents terminal requests from racing a Nitra run; its connection remains available after that run completes. Process-presence checks remain in destructive conversation/worktree operations and directory-binding changes, but never interrupt a running Nitra turn merely because a terminal opened. The legacy explicit terminal handoff remains available through its existing API; idle chat polling does not advertise it as a prerequisite.

The installed Codex protocol has no atomic idle-only `turn/start` precondition. For an unmanaged CLI connection, activity can still begin between Nitra's final status read and its submission; runtime checks narrow that race but do not provide a cross-client transaction.

Nitra uses the default CLI shared daemon for Codex live conversations, conversation forks, title generation and terminal continuation. Fork creation and naming use the chat runtime because creating a fork acquires its writer lock; the retained metadata query process must not own that lock. Remote execution helpers use their existing live connection for forks as well as turns. Nitra does not discover alternative backends, register backend addresses or switch backends per conversation.

Model catalogs and history queries use a retained metadata app-server in each execution environment, including WSL helpers. Before leasing a connection, the session pool checks the selected CLI files for replacement or modification, including npm package metadata. A changed installation starts a new metadata process for subsequent requests. Existing leases drain on their original process; closing or timing out the last lease reaps a retired process. Pool shutdown closes every generation. Runtime detection uses filesystem metadata rather than invoking `--version` for each request. This replacement does not restart the independent shared daemon or interrupt its live turns.

The conversation model picker, collaboration modes, conversation defaults and title model settings read their catalogs through the same live daemon connection used for turns in the selected execution environment. The metadata CLI can be installed or upgraded independently and is not a source of model availability. If the live daemon is unavailable, model discovery reports that failure instead of offering models from another runtime. Upgrading a CLI alone does not upgrade an already installed managed daemon; update the daemon package and verify its running version and `model/list` response before selecting newly released models.

An idle Codex conversation can still have a writer lock held by another app-server, including the native desktop client. Completion events and `notLoaded` metadata from a different server do not establish that this lock has been released. When the default CLI cannot resume because another backend holds the writer lock, Nitra explains the conflict and preserves the draft. An older completed native turn must not overwrite a failed send that never obtained a turn ID. The user can continue in the original client or explicitly retry in Nitra after the original backend releases ownership. Nitra does not remove writer lock files, terminate another client, reconfigure the native desktop application or fork the conversation to bypass ownership.

## API

Requests use the existing local authentication, CSRF protection and optional `X-Environment-ID` routing. Route declarations in `internal/session/routes.go` and `internal/project/routes.go` define the complete API.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/sessions` | List sessions, with optional `project_id` and `cwd` filters |
| `POST /api/sessions/new` | Start a session from a registered checkout, existing worktree or independent context |
| `GET /api/sessions/{session}/bindings` | Read directory bindings, validation and effective state |
| `POST /api/sessions/{session}/bindings` | Confirm an additional project or directory |
| `PUT /api/sessions/{session}/bindings/{binding}` | Update access, role or the selected worktree |
| `DELETE /api/sessions/{session}/bindings/{binding}` | Remove a directory association |
| `POST /api/session-bindings/inspect` | Validate a candidate directory and access before confirmation |
| `GET /api/sessions/{session}/history` | Page through stored provider messages |
| `GET` / `POST /api/sessions/{session}/chat` | Read runtime state or send a turn |
| `POST /api/projects/{id}/worktrees` | Prepare a new or existing branch in a separate worktree |
| `GET` / `DELETE /api/projects/{id}/worktree` | Inspect or explicitly remove a worktree using a reviewed fingerprint |

For example, a registered project conversation can start with:

```json
{"project_id":"project-id","cwd":"/repos/app-worktree","text":"Inspect the implementation","request_id":"unique-request-id"}
```

## Upgrading existing data

The migration runs in a transaction. It backfills the independent session index from historical link records before building bindings. Explicit historical directories and available project associations carry forward. A deterministic primary is chosen using the saved working directory and historical project order. The migration records original rows, including those with no reliable session or path mapping, for recovery and metadata export. It removes the obsolete active tables after the binding conversion. No migration performs Git or filesystem mutations. Historical assistant tables retain their schema names and payloads for transfer and recovery. Interrupted assistant operations are repaired transactionally, including preservation of historical fields unknown to the current application.

To verify an upgrade, open a copy of the old application data in an isolated profile, use the same agent history and repository paths, and check the conversation list and project context. See [migration instructions](brand/nitra/migration.md).

## Codex next-prompt predictions

A successfully completed Nitra Codex turn requests `thread/prediction/request` with its thread ID and source turn ID on the existing live client. The turn is already idle while `prediction_pending` keeps its display SSE stream open for the optional result. `thread/prediction/updated` results must match both identities; failed, empty, invalid and timed-out results leave the completed turn unchanged. Requests have a three-second acknowledgement limit and a fifteen-second total limit. Directory snapshots freeze before prediction collection. Starting another Nitra turn cancels the previous pending request; a native `turn/started` event also ends collection.

When the endpoint reports an unknown or unimplemented method (including Codex CLI 0.171.0), Nitra reuses the title generator's `ReadOnlyThreadParams` to create a separate ephemeral thread. It supplies at most eight visible user/assistant entries and 12,000 characters, inherits the current model, disables shell, hooks, plugins, apps, web search and configured MCP servers, and requests a JSON prompt of at most 240 characters at low effort. It never continues the primary thread. Unexpected tools, invalid output and new primary turns cancel the temporary work; cleanup interrupts unfinished turns and unsubscribes the ephemeral thread. Other request errors do not trigger a second model request.

Predictions are bounded in-memory display state, never saved messages or drafts. The frontend retains the SSE connection through completion, tracks dismissal for the source turn, and only offers a prediction for the current idle Codex turn with an empty editor. Accepting uses the shared composer runtime's draft API. Both browser and native desktop entry points use the same controller and composer implementation. Other providers do not request predictions.

## ACP providers

`internal/acp` owns stdio JSON-RPC, common option parsing and event types. `internal/agy` and `internal/cursor` own executable discovery, startup flags, authentication, diagnostics and provider-specific option discovery. `internal/acp/conversation.go` owns session pagination, replay, prompt draining, session update decoding and cancellation. The session drivers own display projection, approvals and local records. Cursor blocking question and plan extensions use the existing shared approval/form UI and validate replies against the retained request.

An interactive history read during an ACP turn uses the public entries from that turn's initial replay and its latest live entries. Readers wait for startup within the history deadline. Cancelling that read leaves the prompt running. A warm connection carries previous completed entries into the next turn. The idle pool retains at most four connections for ten minutes and releases connections whose display history exceeds its 8 MiB estimate. Automatic post-turn refreshes use the warm snapshot. Explicit refresh and full-text indexing read native history. A superseded replay cannot replace a newer turn or warm an archived conversation. Opening the native terminal releases the local warm connection.

Antigravity list discovery runs once per execution environment across concurrent sidebar, project and search requests. The interactive list waits up to 300 ms for Antigravity and returns the saved index with `discovery_pending` while the bounded two-minute scan continues. Later polls pick up the results. A cold `session/list` can wait for cloud account and model requests even after a successful ACP handshake. Check the agy logs for DNS and network timeouts when the quick diagnostic expires.

Antigravity exposes whole-conversation forks when the installed agent advertises `sessionCapabilities.fork`. The source must be idle and unarchived. The child gets its own session ID and copies the source directory associations. The manage endpoint records a durable request receipt before calling `session/fork`. A lost response never implicitly repeats the mutation.

Cursor CLI aliases are not ACP model IDs: `auto` is represented as `default[]` in the installed protocol. Always use the IDs returned by ACP session setup. Option discovery creates a temporary empty ACP session without a model prompt and does not index it in Nitra. Cursor does not implement `session/close`; ending its dedicated subprocess releases the connection.

## Optional task execution

A task-related run references an existing conversation and captures its resolved
input hash and requirement snapshot IDs. The application coordinator uses the
same creation, turn admission, directory binding and native runtime commands as
ordinary conversations. Task state, runtime state and source Issue state are
independent. A completed agent turn waits for explicit task acceptance. Resource
tab navigation does not change runtime ownership. Task-scoped local Codex MCP
reads use revocable execution capabilities and do not expose remote-write tools.
See [Issues and tasks](issue-tasks.md) for persistence and recovery.
