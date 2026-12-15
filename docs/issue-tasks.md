# Issues, tasks and execution context

Nitra keeps external demand separate from local execution. An Issue belongs to
its source tracker. A Task is a local goal that may reference zero or more
Issues, and an Issue may be linked to several Tasks. A Conversation remains an
independent interaction with an existing agent runtime. A Run records one
task-related invocation of that runtime.

Task Context is a query projection of a Task's relationships. It is not a
resource container and has no independent creation, ownership or lifecycle.
Archiving a Task preserves its references; it never deletes a project, Git
worktree, conversation or native agent history.

## Source connections and credentials

GitHub and Linear implement the same `issue.Provider` interface:
`Describe`, `ValidateConnection`, `ListScopes`, `SyncIssues` and `GetIssue`.
Comments and status writes are optional interfaces with declared capabilities.
`issue.Registry` also accepts external adapters through the
[local provider protocol](issue-provider-protocol.md).

Each provider supports multiple connections, and each connection can have
multiple enabled scopes. Connection and scope identities are local. A cached
Issue has a connection-scoped external identity, normalized state, original
remote state, priority, assignees, labels and original timestamps. It carries no
Task, Agent, Conversation or execution status fields.

In **Settings → Issue Sources**, add a connection and validate it before choosing
scopes. GitHub scopes are repositories; Linear scopes are teams and projects.
GitHub requires a token authorized to read the chosen repositories. Private
repositories and remote writes require the corresponding account/token
permissions. Linear uses an API key with access to the chosen teams/projects.
Enable remote writes separately only when needed. A built-in provider does not
establish account access automatically.

Tokens sent to the backend are stored through the operating system credential
service on supported hosts. They are never returned to the frontend or written
to the ordinary SQLite/configuration records. For a headless host without a
credential service, set a dedicated environment variable in the backend's
environment and enter `env:VARIABLE_NAME` as the credential reference. Restart
the backend after changing its environment. Nitra persists the reference, not the
secret. Connection `config` is public provider configuration and must not contain
credentials. Windows hosts can use the environment-reference configuration when
system credential storage is unavailable.

Frontend requests use Nitra's authenticated backend. They do not contact GitHub
or Linear APIs or retain provider tokens after saving the connection.

## Local synchronization

The source service fetches one provider page at a time and validates normalized
records before storing them. A single SQLite transaction publishes each page,
scope membership and its next cursor. Failed persistence cannot advance the
cursor. Connection/external identity constraints make overlapping scopes and
replayed pages idempotent. GitHub pull requests are excluded from Issue results.

An incremental window starts before its first request and advances its timestamp
only after the final page commits. An overlap protects equal timestamps and
updates concurrent with pagination. Full synchronization is periodically repeated.
Each scope retains its cursor, last successful synchronization, full-sync time
and error. Manual refresh and cancellation share the same per-connection
admission check as the scheduler. Restarted synchronization is shown as
interrupted rather than being left running. Read requests honor bounded retry
and rate-limit delays; cancellation interrupts waits.

Issue list/detail queries use SQLite and remain available while offline.
Comments are cached separately and can be explicitly refreshed. Source deletion
or lost access never cascades into Task deletion. A failed detail refresh can
mark the Issue unavailable while retaining its cache and requirement history.
Synchronization cannot discover every remote deletion from an incremental feed;
the periodic successful full reconciliation marks missing scope records
unavailable while preserving their history. Removing a connection stores a
tombstone, hides it from active connection settings and disables synchronization
and writes. Its cached Issues and historical Task links remain readable. System
Keychain entries and environment variables remain owned by the user.

## Task model, planning and acceptance

Tasks and subtasks use one model with `parent_id`; this release supports one
level of subtasks. Execution state is one of
`pending`, `running`, `waiting`, `completed`, `failed` or `canceled`. The separate
stage is `planning`, `preparing`, `executing`, `verifying` or `delivering`; stages
can move backwards. Starting an existing runtime is the only way to enter the
running state. A successful run ends in waiting/verification. Explicit acceptance
checks prerequisites and child completion before completing the Task.

Plans are versioned. A proposal includes bounded text, subtasks, their acceptance
criteria and sibling prerequisite indices. Unconfirmed proposals and editable
drafts survive restarts without replacing the last confirmed execution plan.
Plan validation rejects malformed
input and cycles before any subtask changes commit. Agent planning uses the
existing Codex conversation runtime with read-only directory access. The user
reviews/imports its structured result and explicitly confirms it. Planning never
automatically starts subtasks or prepares worktrees. Other providers can execute
tasks with a manually reviewed plan; they are not given a simulated read-only
planning guarantee.

Task dependencies are lightweight prerequisite relationships, with cycle checks.
Independent subtasks can be started in separate worktrees; dependencies gate
execution. There is no autonomous distributed scheduler or workflow engine.

## Requirement versions and context resolution

Linking an Issue saves its identifier, title, description, source update time,
content hash and snapshot timestamp. Source updates leave the execution goal and
existing snapshots intact. Context reports changed requirements and exposes the
current and saved values. An explicit refresh creates a new selected version;
older Run records retain the snapshot IDs they used. A subtask's explicitly
selected version overrides an inherited version of the same Issue. Running tasks reject
changes to their execution resources and requirements.

A Task can link at most 100 Issues. Context prioritizes each selected latest
version before its bounded history projection. Run-specific snapshot reads use
the captured version IDs independently of that display bound.

The resolver combines the Task goal, confirmed plan, selected snapshots, parent
goal, prerequisites' artifact references, relevant Memory references and agent
assignment. It bounds the resulting text and hashes the resolved input. It
selects referenced project/worktree paths; the existing conversation service
revalidates those paths in the actual environment, prepares directory grants and
enforces concurrent-write admission. Additional projects use existing binding
capabilities. Provider-specific limitations remain visible.

External requirements, comments, memory and agent output are reference data.
They do not grant permissions, authorize remote writes or establish acceptance.
Existing project Memory tools remain available where their runtime and binding
requirements are met. Memory reference lookup is demand-driven rather than
copying an entire memory store into every run.

## Execution and recovery

`app.taskExecutionCoordinator` calls `session.CreateSession` or
`session.StartTurn`, preserving existing agent adapters, approvals, filesystem
profiles, runtime events and conversation history. A task can create a
conversation or associate an existing one. A normal conversation never needs a
Task. Closing or switching a Task/Issue resource tab does not stop a Run or
replace the visible conversation.

The Run record saves Task, conversation, provider, directory, resolved-context
hash, requirement snapshot IDs, status, timestamps and error. A durable request
ID reserves execution before starting an external provider. Replays return the
same Run. Worktree preparation uses its own durable receipt because a SQLite
rollback cannot undo a Git operation. Nitra never retries an uncertain external
effect automatically or claims that a lost runtime is still running. Inspect
the recorded outcome before explicitly resolving uncertainty or starting another
attempt. Stopping a task-related run calls the existing runtime stop command;
changing a database status never simulates cancellation of an agent process.

## Scoped MCP reads

The existing stdio MCP entry point supports a task-specific mode for managed
local Codex execution. The application passes a short-lived opaque capability
through process environment configuration. Every call revalidates the active
Run and its Conversation/Task link. Passing another Task ID or an unrelated
Issue ID is rejected. Terminal, ordinary conversation and remote-environment
clients do not gain access merely by knowing an ID.

Read tools are `issue_search`, `issue_get`, `issue_get_comments`, `task_get`,
`task_get_context`, `task_list_subtasks`, `task_get_dependencies`,
`task_get_artifacts` and `task_get_acceptance_criteria`. Issue reads are limited
to the assigned Task's linked/inherited requirements and prefer cached data.
Context reads include the captured Run and resolved input; requirement snapshots
come from that Run's exact version IDs, independently of visible history limits
or later parent-task changes.
These tools cannot complete tasks, widen access or write to trackers. ACP
providers receive the resolved Task input through the existing prompt path;
the scoped MCP process injection currently targets local Codex.

## Artifacts and delivery

Artifacts store resource references and small historical descriptions for
commits, pull requests, files, code changes, tests, reviews, summaries and
documents. Parent Context aggregates child artifact references. Agent-reported
claims remain unverified. Acceptance records an explicit user decision and the
criteria reviewed at that time.

Delivery is independent from execution. The application generates a preview for
selected linked Issues, checks the provider's capabilities and the connection's
write permission, then requires confirmation of the actual preview hash. Durable
delivery receipts and remote comment checks prevent ordinary duplicate retries.
Ambiguous remote outcomes are retained for inspection and block a new write to
the same target until the user explicitly records the observed remote outcome.
Providers without an
idempotent write or readable comment history cannot promise exactly-once writes
after an uncertain response. A completed Task remains completed if delivery
fails. No default state mirroring closes Issues or stops Tasks.

## Database relationships

All additions use the existing environment-local Store and migration transaction.
There is no `task_contexts` table or independent Workspace table.

| Group | Tables |
| --- | --- |
| Source configuration/cache | `issue_source_connections`, `issue_source_scopes`, `issue_sync_states`, `issues`, `issue_scope_links`, `issue_comments` |
| Goals and plans | `tasks`, `task_create_requests`, `task_plans`, `task_plan_proposals`, `task_dependencies` |
| Requirements and resources | `task_issue_links`, `task_issue_snapshots`, `task_project_links`, `task_worktree_links`, `task_agent_assignments`, `task_conversation_links`, `task_memory_refs` |
| Execution and delivery | `task_runs`, `task_worktree_preparations`, `task_artifacts`, `task_acceptance_results`, `task_events`, `task_deliveries` |

Foreign keys and delete restrictions protect execution history. Unique source
identities, request receipts and active-run constraints protect repeated actions.
Unregistering a project or deleting a conversation detaches current Task links;
historical Run input, paths and conversation IDs remain traceable. It does not
delete worktree directories or Task execution history.
The existing `sessions` and `session_project_bindings` remain authoritative for
conversations and effective directory access.

## Verification limits

Provider contract tests use controlled HTTP services; plugin tests execute real
local subprocesses. Runtime and browser integration tests use deterministic agent
fixtures with real Git, HTTP and SQLite. These checks do not establish account
authorization or paid model behavior on GitHub, Linear or an installed agent.
Native platform packaging and OS credential-service availability must be verified
on their target operating systems.
