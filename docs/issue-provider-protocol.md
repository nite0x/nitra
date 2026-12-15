# Issue source provider protocol

Nitra's built-in GitHub and Linear adapters and external providers implement the
same issue-source contract. Providers own remote tracker data; they do not own
Tasks, Conversations, worktrees or Nitra's database. Issue IDs are local cache
identities; `external_id` is the provider's stable remote identity within a
connection. A connection may contain several scopes.

## Register a local provider

Open **Settings → Issue Sources → Register Provider**, choose the absolute path
to a local manifest, read the trust notice, and explicitly acknowledge trust.
Registration starts the process and validates its handshake before making the
provider available in the normal connection picker. Removal stops the provider
and unregisters its adapter. Cached issues and historical Task links remain.

Providers execute with the user's operating-system account permissions. An
independent process is **not an operating-system sandbox**; manifest capability
declarations only control Nitra's offered operations. Only install trusted code.
The registration receipt stores the manifest path and its SHA-256 hash. A changed
manifest requires registration again. This receipt does not attest interpreter,
executable, imported library or script contents; review changes to those files
before running a provider. No online distribution or plugin marketplace is used.

Registered manifests are discovered from the application's data directory under
`issue-providers/`. A missing executable, changed manifest or incompatible
protocol is displayed as an unavailable provider without preventing application
startup. Provider registration receipts never contain connection credentials.

The same operations are available through authenticated application routes:

| Route | Input or response |
| --- | --- |
| `GET /api/issue-plugins` | `{plugins: [...], trust_notice: string}` |
| `POST /api/issue-plugins` | `{manifest_path: "/absolute/manifest.json", trusted: true}` |
| `DELETE /api/issue-plugins/{id}` | Removes the registration and stops the process |

## Manifest

```json
{
  "id": "community.example",
  "name": "Example Issues",
  "version": "1.0.0",
  "type": "issue-source",
  "protocolVersion": 1,
  "runtime": {
    "transport": "stdio",
    "entrypoints": {
      "linux-amd64": {"command": "./provider", "args": []},
      "default": {"command": "python3", "args": ["provider.py"]}
    }
  },
  "capabilities": ["issue.read", "incremental_sync", "comment.read"],
  "configuration": {
    "type": "object",
    "properties": {"endpoint": {"type": "string"}},
    "required": ["endpoint"],
    "additionalProperties": false
  }
}
```

IDs use a namespaced lower-case form such as `company.product`. The entrypoint
lookup order is `GOOS-GOARCH`, `GOOS`, then `default`. A command containing a path
separator is resolved relative to the manifest directory; a bare executable is
resolved through `PATH`. Arguments are passed directly without a shell. The
working directory is the manifest directory. Use the appropriate interpreter or
executable for each supported platform.

`configuration` is an optional JSON Schema for the connection's public `config`
object. The host validates it before every operation. External `$ref` resources
are disallowed. Put access credentials in the connection credential field, never
in the manifest, public configuration, issue metadata or error messages.

## Transport and initialization

The plugin reads UTF-8 JSON-RPC 2.0 from stdin and writes responses to stdout.
Each message is exactly one compact JSON object followed by a newline. Stdout is
reserved for protocol messages. Use stderr for diagnostics. A message is limited
to 4 MiB; the manifest is limited to 1 MiB. JSON-RPC batching and provider-initiated
requests are unsupported. Notifications are ignored and cannot alter Task state,
permissions or application events.

Nitra serializes requests per provider process and supplies positive numeric IDs.
Every response echoes the exact request ID and includes exactly one of `result`
or `error`. Invalid JSON, an unexpected ID, oversized messages and process exit
fail the operation. A request deadline, including time queued behind another
request to the same provider, is at most 15 seconds. Caller cancellation
or timeout closes stdin and terminates the owned process tree; a later operation
starts a fresh process and handshake. Read operations may be retried by the sync
engine. Do not assume a canceled mutation was rolled back remotely.

The first request is always:

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocol_version":1,"capabilities":["issue.read","incremental_sync","comment.read"]}}
```

The result is the standard provider descriptor:

```json
{"jsonrpc":"2.0","id":1,"result":{"id":"community.example","name":"Example Issues","version":"1.0.0","protocol_version":1,"capabilities":["issue.read","comment.read"]}}
```

Identity, name, version and protocol must match the manifest. Negotiated
capabilities must be a subset of manifest declarations and retain `issue.read`.
The manifest's configuration schema remains authoritative. Optional capabilities
are `incremental_sync`, `comment.read`, `comment.create` and `issue.transition`.
The host uses the negotiated capabilities when offering operations.

## Operations

Every operation after initialization receives:

```json
{
  "connection": {
    "id": "local-connection-id",
    "provider_id": "community.example",
    "name": "My source",
    "enabled": true,
    "allow_write": false,
    "config": {"endpoint": "https://tracker.example"}
  },
  "credential": "ephemeral-access-token"
}
```

The host resolves credentials before dispatch and sends them only through the
pipe. Connection API responses omit the token. Never log the request or
credential. The host keeps bounded stderr diagnostics in memory, redacts known
credentials and does not expose raw stderr through the API; plugin authors must
also avoid emitting secrets of their own. On application shutdown or provider
removal stdin closes and the process tree is terminated. Detached Unix daemons
that start their own session fall outside process-group ownership.

| Method | Additional parameters | Result |
| --- | --- | --- |
| `connection.validate` | None | `{account: UserRef, capabilities: string[]}` |
| `scope.list` | None | `{scopes: Scope[]}` |
| `issue.sync` | `{request: {scope: Scope, cursor: string, since: string}}` | `{issues: Issue[], next_cursor: string}` |
| `issue.get` | `{external_id: string}` | `Issue` |
| `issue.comments` | `{external_id: string}` | `{comments: Comment[]}` |
| `issue.comment.create` | `{external_id: string, body: string}` | `Comment` |
| `issue.transition` | `{external_id: string, state: string}` | Updated `Issue` |

The last three operations require their corresponding negotiated capability.
Writes also require the connection's write grant and explicit user-authorized
delivery. A provider cannot expand that grant. Return an ordinary JSON-RPC error
with a stable numeric code and a concise safe message on failures:

```json
{"jsonrpc":"2.0","id":3,"error":{"code":-32000,"message":"Tracker unavailable"}}
```

### Records

`Scope` contains `external_id`, `name`, `kind` and `enabled`; Nitra supplies local
`id` and `connection_id`. `UserRef` contains `id`, `name` and optional `url`.
`LabelRef` contains `id`, `name` and optional `color`. `Comment` contains `id`,
`body`, `author: UserRef`, `created_at` and optional `url`.

`Issue` contains `external_id`, `identifier`, `title`, `description`, `url`,
`status`, `remote_status`, optional numeric `priority`, `assignees: UserRef[]`,
`labels: LabelRef[]`, `created_at`, `updated_at`, `available` and `metadata`.
Timestamps use RFC 3339 UTC. Normalized status values are `open`, `in_progress`,
`completed` or `canceled`; retain the source's exact state in
`remote_status`. The host supplies local identity, connection and sync time.
Providers must not include Task, Conversation, Agent or execution state fields.

### Synchronization guarantees

`issue.sync` returns one page. An empty `next_cursor` finishes the scan. A cursor
must be deterministic and scoped to the connection, scope and sync window;
preserve stable ordering for equal update timestamps. Apply `since` inclusively
to avoid dropping records on timestamp boundaries. Return overlapping issues
with the same stable `external_id`; the host deduplicates them across scopes.
The host persists each page and its cursor in one transaction before requesting
the next page. Full reconciliation and incremental watermarks belong to the
sync engine, not the provider process. Never read or write Nitra's SQLite files.

## Runnable reference

[`examples/issue-provider`](../examples/issue-provider/manifest.json) supplies a
Python standard-library provider for a user-maintained local JSON source. It
supports real file reads, scope discovery, incremental pagination, issue details
and comments. It deliberately declares no write capability.

1. Register the absolute path to `examples/issue-provider/manifest.json`.
2. Create a **JSON File Issues** connection with public configuration
   `{"path":"/absolute/path/to/examples/issue-provider/issues.json","page_size":50}`.
   Leave the credential empty.
3. Validate the connection, select **All issues**, and synchronize.
4. Open the resulting issue and create a Task through the standard UI.
5. Edit the source's issue and advance its `updated_at` to verify synchronization
   and explicit Task requirement-snapshot updates.

Run protocol checks with `go test ./internal/issue -run '^TestPlugin'`. They cover
manifest trust, discovery, capability negotiation, malformed and oversized
messages, response identities, cancellation, process crashes, bounded stderr,
secret redaction, configuration validation and the Python reference process.
