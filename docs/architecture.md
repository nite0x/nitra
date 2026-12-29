# Application boundaries

Nitra is a modular monolith: the Go backend serves both the browser UI and the
Tauri host. Each execution environment retains its own store, provider clients
and directory coordination. Worktree lifetime remains independent of a
conversation. See [session architecture](session-architecture.md) for identities,
provider ownership and persistence semantics.

## Frontend modules

The [frontend module guide](../frontend/README.md) documents the complete directory
map. `frontend/entrypoints` selects build/startup boundaries; `app` composes the
shell and per-feature adapters; `features` owns business UI and runtime; `entities`
owns shared project/conversation records and rules; `core` and `api` own transport;
`shared` owns generic controls, localization and utilities. The manifest in
`frontend/architecture.json` rejects reversed dependencies, undeclared feature
integrations and feature cycles during `web:check`.

## Frontend ownership

| Owner | State and responsibilities |
| --- | --- |
| Application host (`web/core/page-host.js`) | URL history, pane placement, focus, visibility and shared read coordinator |
| Page controller and bridge | Page scope, selection restoration, dialogs and subscription lifetime |
| Conversation controller | Draft identity, pending submission, history pagination and live display state |
| Backend and provider | Directory grants, authoritative turn execution and native conversation history |

Static React views supply markup; native page controllers own their DOM and
listeners. Interactive React islands own their mounted subtrees. Do not
attach a second state owner or replace an island's DOM from a native controller.
When moving more controller logic, add checked TypeScript modules under
`frontend/features` or `frontend/core` according to ownership; keep the remaining JavaScript
as integration glue. A full framework rewrite is not required to cross this
boundary.

`frontend/core/api-client.ts` owns environment headers, decoding, structured
errors and rejection of ambient responses after environment changes. Explicitly
scoped requests retain their original environment. Both ordinary pages and the
terminal use this client. Errors retain the server's code, command and request
identity for recovery.

`frontend/core/request-cache.ts` owns one application-wide read coordinator.
Same-environment startup and session reads share responses for one second;
every caller receives an independent body. Headers and query order are
normalized. Mutations invalidate before and after delivery, explicit refreshes
invalidate immediately, and abortable requests retain their own cancellation.
Page-specific query generations and list caches still belong to their views.

## Workspace rendering

The browser and desktop shell use one document. The page host positions retained
React roots for the main workspace, sidebar, resources, conversations and terminals.
The chat bundle loads on demand. Each conversation pane owns its controller, draft,
history and streams. The host passes snapshots, layout capabilities and callbacks
directly. Scope visibility, resize, file and drag events to their owning pane.
Use document events only for application-wide actions.

Closing a reader releases its listeners and streams. The backend remains
responsible for the run. The compatibility entry points still use the message
formats in `frontend/core/page-protocol.ts`. Untrusted visualization previews
remain in sandboxed frames.

## Backend ownership

| Owner | Responsibilities |
| --- | --- |
| `app` | HTTP and desktop startup, environment selection, authentication, and shutdown |
| `session` command methods | Session creation, turn admission and steering, stopping, approval and saved binding changes |
| `session.chatRuntime` | Current and closing workers, display retention, provider startup and title task lifetimes |
| `codex`, `acp`, `codexcloud` | Provider transport and protocol operations |
| `agy`, `cursor` | ACP executable discovery, credentials and provider-specific model options |
| `project` | Repository registration, Git actions and independent worktree lifecycle |
| `execution` | Environment-scoped tools, filesystem access and checkout admission claims |
| `store` | SQLite queries, durable receipts, transaction boundaries and historical recovery |
| `issue` | External tracker contracts, credentials, cached issues, synchronization and local provider processes |
| `task` | Goals, plans, dependencies, requirement versions and task-owned relational persistence |
| `app.delegationService` | Bot grant and target checks, normal session admission, observation and receipt recovery |
| `app.taskExecutionCoordinator` | Task preparation, existing conversation commands, run observation and explicitly approved delivery |

HTTP handlers translate inputs and outcomes for the command methods. Provider
drivers project events into the conversation state and own their connections
through protocol cleanup. Codex and ACP keep distinct turn settings and startup
results. Both use the same run registry and approval reply capability. ACP
history and live prompts share update decoding and RPC event draining. Catalogs
use the shared model representation in `internal/model`.

ACP transports own the agent process and its session-scoped descendants. Closing
the transport or canceling its context first closes stdin and allows one second
for the agent to clean up its MCP clients. Unix transports use a private process
group, then SIGTERM and a bounded SIGKILL fallback. Windows transports assign a
suspended agent to a Job Object before resuming it, so even fast-starting children
inherit ownership. Cleanup also runs when the agent exits unexpectedly and does
not depend on children closing inherited output handles. A deliberately detached
Unix daemon that starts its own session remains outside this ownership boundary.
Tests use real agent, MCP child and grandchild processes; they never require an
installed provider or send model prompts.

Creation fingerprints keep their original JSON representation and field order.
The store publishes the local session index, bindings or native directory
metadata, and the creation receipt in one transaction after the provider call.
A pending receipt survives ambiguous provider outcomes and prevents automatic
resubmission. The same admission principle applies to ordinary turns, steering,
asynchronous answers and cloud input. SQLite access stays in persistence code:
the existing Store and the Issue/Task modules reuse the same connection and
migration transaction. HTTP adapters and MCP tools call application/domain
services rather than issuing database mutations.

## Issues and tasks

An Issue is an external tracker's locally cached record. A Task is an independent
execution goal, with optional Issue references and immutable requirement
snapshots. Task Context is a relational query projection owned by its Task; it
has no independent container, lifecycle or resource ownership. Projects,
worktrees and conversations keep their existing lifetimes. Ordinary
conversations do not require a task.

The application coordinator resolves bounded task input and calls the existing
conversation service. A successful runtime turn moves a task to verification;
explicit acceptance completes it. Delivery has its own durable receipt and
requires user confirmation, so a writeback failure does not fail completed
execution. See [Issues and tasks](issue-tasks.md) and the
[external provider protocol](issue-provider-protocol.md).

## Backend lifecycle

HTTP observers inherit request cancellation. An admitted provider turn owns its
own lifetime and continues after a pane disconnects. Application shutdown cancels
server request contexts so open SSE connections can drain promptly. The runtime
closes admission, detaches cloud observers, requests parallel interruption of
managed local and remote turns and waits up to three seconds in total for its
runs, startup and title workers. Remote execution and storage close after the
session service. Closing a Tauri window retains the detached backend according
to the existing native host contract.

## API contracts and diagnostics

`internal/apitypes` owns creation requests, directory binding inputs, turn
settings and the common error envelope. Run `npm run api:generate` after changing
those types. `npm run api:check` rejects drift in the generated
`frontend/api/contracts.ts`; the generator does not import runtime services or
embedded frontend assets. Frontend domain types narrow permission and access
values while deriving shared fields from those contracts.

Errors keep their existing human-readable `error` and add a stable `code`.
Creation distinguishes conflicting payloads, uncertain receipts, directory
conflicts and provider failures. The HTTP diagnostics boundary generates
`X-Request-ID`; common error bodies include the same identity. Structured logs
follow request, environment, creation receipt, session, run and turn identities.
Do not log prompts, attachments, credentials or provider output. The original
ResponseWriter passes through unchanged so SSE and WebSocket capabilities are
preserved.

## Builds and verification

`npm run build` is the complete frontend build used by browser startup, desktop
preparation and CI. It compiles application and chat assets before Go embeds
them, then writes `web/ui/build-manifest.json` with byte counts, gzip sizes and
SHA-256 hashes. The manifest has no timestamps and can be compared across builds.
Use its per-entry measurements before introducing shared runtime chunks or
changing pane isolation.

`frontend/` contains the layered component and module sources; `web/core` and `web/features`
contain the remaining native controllers and styles. `web/ui` and
`web/chat/highlight` are ignored build outputs. Existing checked-in chat bundles
are distribution snapshots, not edit targets; regenerate them from their source.
The build manifest is generated, ignored and embedded with the application UI.

Keep focused TypeScript tests for stale responses, invalidation and protocol
validation, and Go tests for creation receipts and lock ordering. The Chromium
suite in `scripts/browser` exercises the real embedded UI, Git and SQLite with a
deterministic provider fixture. It does not contact a model or use personal
projects. Native window commands still require platform-specific desktop checks.

## Bounded transport and shutdown work

ACP writers serialize frames through a cancellable gate. A caller deadline while
writing closes the unusable transport so a partial frame cannot corrupt the next
request. Waiting callers do not allocate writer goroutines. Event overflow closes
the transport with an explicit error instead of silently dropping updates or RPC
requests requiring permission replies. Normal event and response ordering remains
owned by the existing reader and event pump.

Memory authorization and Engram execution share one eight-second request budget.
Binding lookup uses a context-aware query, including the wait for the metadata
store's single connection. Revoking a grant cancels both authorization and provider
work. Terminal manager shutdown signals its bounded set of sessions concurrently
under one three-second deadline; concurrent close calls share the same shutdown.

## Bot delegation

The personal Bot has independent topics. The client supplies an immutable X-Nitra-Topic ID on requests and streams. The first accepted message or delegation creates the topic in its transaction. Migration uses explicit divider IDs and dispatch ownership, with zero for the earlier history. Each topic owns a provider runner, workspace, segment pointer and read cursor. Global profile settings and permitted long-term memories remain shared. A topic with active work cannot be cleared or deleted. The turn grant identifies a persisted reply and its paired user message. The private MCP server exposes `dispatch_task`, `list_projects`, `agent_list`, `agent_delegate`, `agent_status`, `agent_result` and `agent_continue`. It also exposes topic-scoped `agent_links`, `agent_link`, `agent_runs`, `agent_stop`, `agent_plan`, `agent_control` and `project_preference`. The authenticated manual dialog shares the same admission service. External project MCP clients and target conversations receive no Bot grant.

For a single assignment, the Bot suggests the operation, title and optional branch label via `dispatch_task`. The application resolves the source from the live turn grant. It checks the outer request, uses the stored message as the instruction and keeps memory and host context separate. A reference to the preceding proposal includes that reply only. The manual dialog and remote management tools retain their explicit targeting contracts.

The local resolver checks explicit project names and directory basenames, topic links and configured bindings before matching feature tags. With up to 48 authorized projects it can read the first 32 KiB of each local README on demand. A process cache retains only tag indices, size and modification time. Project text cannot grant access. Unresolved choices use the existing topic selection card. Each transition rotates its token. A typed answer must follow the request or its last answer.

The SQLite setting `assistant.dispatch` stores default, development, analysis and review providers, current-directory preference, fallback consent and confirmation. Missing values inherit the system agent, isolate writes and disable fallback and confirmation. Only a standalone user instruction or a validated profile patch can change these fields. Explicit choices and the original conversation take precedence over project and task preferences, the dispatch default and the environment default. Automatic fallback is limited to configured alternatives. Read-only tasks require provider enforcement.

The validated dispatch state carries the registered project, checkout, agent, access mode, source and decision labels. New isolated writes use the existing project worktree service and repository lock, with a sanitized branch hint and a collision suffix. The default base uses local remote HEAD metadata or the repository's branch suggestion. Existing checkouts are revalidated against the registered Git common directory. The session service checks overlapping active directories under the checkout reservation. After isolation the card records the resulting checkout before provider admission. A known failure can retry there. An uncertain receipt never starts another turn automatically.

SQLite records message retry keys in `assistant_send_requests`. Each row of `assistant_dispatch_rounds` links a source item and operation key to one card and one session admission request. The first round establishes the delegation identity. An automatic assignment uses one operation key per source message. Repeated calls reuse that round even if the model changes its suggestion. Explicit group steps keep separate operation keys. The card payload holds the destination snapshot and bounded result. Appending the terminal notification and marking the round delivered share one transaction.

Run center looks up the latest dispatch admission per active conversation in the environment's receipt index. A single host lookup verifies the environment, session and original run against each dispatch card. The plan ID or originating timeline message identifies the batch. Plan retries must match the current step's delegation and round. A user can resume a delegated conversation with a new run ID. For a linked pre-existing conversation, grouping applies only to the explicit delegation turn. Missing records leave the conversation independently accessible. Provider child agents stay in the owning turn's execution snapshot and never enter this lookup.

The session service owns the execution. Observers follow the exact request ID and publish card changes through the existing Bot stream. Restart recovery reads creation, input and run receipts, including offline environment stores, without contacting providers. The optional live test uses a disposable project and authenticated Antigravity and Codex installations. Run `TEST_NITRA_AGY=1 go test ./internal/app -run '^TestProbeAgy$' -v -count=1 -timeout 6m` only when real model calls are intended. Review any requested permission in the isolated test service.

The host validates up to eight steps before accepting a dependency graph. Each group in `assistant_groups` stores a versioned private snapshot with the source, operation key, dependency edges, retry history, cancellation intent, control keys and repair budget. A compare-and-swap transaction updates the projection on one timeline card. Group child rounds retain ordinary request and run receipts but stay out of the timeline list. The group becomes unread once when execution ends.

The coordinator admits at most two Bot operations, sharing read leases and serializing overlapping writes. It checks scope again after waiting. A queued group step without an admission can resume after receipt reconciliation. A provider call with an uncertain result is never replayed. Only side-effect-free discovery receives transient connection retries. Stopping a group freezes pending starts and addresses each running turn by session and run ID.

`assistant_access`, `assistant_once`, `assistant_links` and `assistant_selections` store the Bot scope, source-specific grants, topic associations and pending choices. These policies are independent of native provider permissions. The existing memory service combines explicit preferences, project-scoped records and available Engram previews, respecting `assistant_memory_exclusions`. References passed between steps carry bounded evidence and workspace versions. Verification and review require a stable checkout. A single explicitly authorized repair can resume the original edit conversation and invalidate dependent results.

For an opt-in three-stage provider check, run `TEST_NITRA_PLAN=1 go test ./internal/app -run '^TestProbePlan$' -v -count=1 -timeout 6m`. The disposable repository includes a shell regression test. An authenticated Antigravity Bot assigns separate Codex edit, verification and review conversations.
