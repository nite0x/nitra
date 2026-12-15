# Session titles

This document describes current title behavior. Upgrading does not bulk-rename existing sessions, and there is no bulk legacy-title repair action.

## Current naming behavior

An empty `name` means no formal title. The UI displays a localized unnamed/new-session placeholder without writing that placeholder into the name field. A user can deliberately choose the same text as a manual name; its provenance matters more than its spelling.

New-conversation headers and pane selectors retain their default labels while the user types. Draft text is not used as a live title.

For a new Codex session, preserve an existing formal title first. Otherwise leave its name empty while automatic topic naming runs; the UI uses its localized unnamed placeholder. Do not write the submitted input as a title before inference.

After Codex accepts the first input of a Nitra-created session, the backend can attempt one topic-title generation in parallel with the main reply. It uses at most the first 4,000 Unicode characters of that input and an independent ephemeral model conversation, requesting a structured title of at most 28 characters with low reasoning effort. Image-only, code-only or context-only input is skipped; an assistant reply is not used as replacement input.

The title-model setting is independent of the body model. Settings offers models from the current environment, with following the conversation model as the default. It is saved in that environment's `settings.session_title` and does not change global Codex configuration. A failed selected model does not silently switch to another model.

Title generation consumes an additional model request and has a 30-second deadline. Its isolated, read-only temporary conversation disables tools/integrations such as MCP, plugins, apps, hooks, web search and multi-agent execution. The naming prompt/output is not appended to the original session history. Backend shutdown cancels the operation and cleans up its connection.

Before writing the generated title, recheck local provenance, timestamps, archive state and Codex's current title. Write only while the title still matches the original expected value; manual or external renames take precedence. Confirmed success is stored as `title_source=generated`. Later turns can proceed while naming is pending.

Failure, timeout or invalid output falls back to the first meaningful line of the submitted text, up to 28 Unicode characters including any ellipsis, and surfaces a notice. Strip common Markdown syntax and link targets; skip fenced code, standalone images, context blocks and bare URLs. Confirmed fallback naming is stored as `title_source=initial`; if the provider cannot be opened, retain the fallback locally. Recheck title ownership before either write, so manual and external names win. Shutdown cancels naming without applying a fallback. An uncertain write keeps the fallback locally until fresh provider metadata can confirm the remote name. Later sends, refreshes and retried creation requests do not trigger another model naming attempt. Existing historical sessions do not receive generated titles in bulk.

Manual renaming writes to Codex first and then saves `title_source=manual`. A session's title does not subsequently track project names or page scopes. Later explicit Codex renames can synchronize through a fresh metadata read.

## Provenance and concurrency

| `title_source` | Meaning |
| --- | --- |
| `initial` | Fallback title extracted from first input (also used by providers without topic inference) |
| `generated` | Topic title generated from first input |
| `manual` | Explicit rename through Nitra |
| `codex` | Name read/notified by Codex |
| `legacy` | Older nonempty name with unknown origin |
| Empty string | No known name |

`title_changed_at` records the update time. Metadata reads carry their start time, so a read started before a manual rename cannot restore an older title. Empty responses retain a known name; unchanged responses retain provenance. Unversioned rename notifications do not directly replace manual names, while newer metadata can still discover external changes.

Provenance and timestamps are included in metadata backup/import. Older backups remain importable. Migration marks older nonempty names as `legacy`; it does not clear a name merely because it matches a localized placeholder.

Codex's public rename API has no compare-and-set version parameter. Nitra serializes its own final title writes and rechecks state, but cannot eliminate the final cross-client check/write race.
