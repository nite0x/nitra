# Migrating from Yolu or Work Hub to Nitra

The application is now **Nitra**. The main executable is `nitra` (`nitra.exe` on Windows), the backend is `nitra-backend`, and release filenames begin with `nitra_`. The public repository is <https://github.com/nite0x/yolu>.

## Before upgrading

1. Finish active Git operations and session work. In the old application choose **Quit and stop backend**; closing the window alone leaves the backend running.
2. Stop backends using custom `--data` paths separately. Back up the whole business data directory: `%LOCALAPPDATA%\WorktreeHub` on Windows, or `~/.local/share/worktree-hub` on macOS/Linux, unless overridden.
3. Back up repositories, worktrees and Codex data separately. The rename does not require manually renaming the database or moving worktrees.

## Automatic default profile migration

On first normal launch without an explicit `--data`, Nitra looks for the old profile described above. It takes the old backend lock and copies regular files to a private staging directory beside the destination. It excludes the instance lock and service discovery files, checks file hashes and runs SQLite quick_check on the copied main database before publishing the directory.

- macOS/Linux now use `~/.local/share/nitra`. Windows uses `%LOCALAPPDATA%\nitra-data` to keep data outside the installer directory.
- Existing Nitra directories always take precedence. No directories are merged. Preview profiles and explicit `--data` directories stay in place. Continue passing the same custom path.
- An active old backend, unsupported link or special file, low disk space or failed verification can prevent migration. Resolve the reported issue and retry. Do not create an empty destination while troubleshooting.
- Keep the original profile and all referenced paths. To roll back, quit Nitra and stop its backend, then reopen the previous version on its original profile. Changes after the copy are independent. Do not run both versions together.
- After upgrading, verify projects, drafts, assistant history and memory. For external Codex or Claude MCP registrations, use Settings to register `nitra`, verify the command and profile, then retire the old `yolu` entry. Nitra does not rewrite external CLI configuration automatically.

## Platform steps

- **macOS:** stop the old application, remove the old `Yolu.app` or `Work Hub.app` from Applications, install `Nitra.app`, and update Dock pins. Do not run the old and new normal editions together. Preview builds retain their separate application identity and data paths.
- **Windows Tauri packages:** extract the complete Nitra release directory and run `Upgrade.cmd`. The script identifies the current user's Nitra/Yolu/Work Hub installation, verifies files, safely stops the default backend, creates a backup, removes the old-name NSIS installation when necessary, and installs Nitra. If multiple installations exist, use `Upgrade-Nitra.ps1 -InstallDir <path>` after stopping them. For manual migration, stop and uninstall the old app while retaining data, then install Nitra.
- **Early Windows script installations:** the compatibility `Install.cmd` writes `Nitra.exe` to the existing installation directory, uses the old executable's stop entry point when needed, and replaces Start menu shortcuts. Stop launching the old executable. This is the legacy Go/WebView2 path, not the current Tauri release pipeline.
- **Linux DEB:** stop the old application, then use `sudo apt install ./nitra_<version>_x86_64-unknown-linux-gnu.deb`. The new package declares replacement/conflict with `yolu` and `work-hub`; apt handles removing that package. If a direct `dpkg -i` encounters a conflict, remove the old package before installing. Maintenance scripts check both old and new host/backend process names.
- **AppImage:** safely stop the old backend, replace the file and update any manually created launcher path.

Open Nitra and verify projects, worktrees, session bindings and history before removing remaining old application files. A mismatched old backend is not silently reused; stop it through the old application and retry. Do not remove authentication/discovery files to bypass this check.

On first open, the backend migrates legacy Workspace records into session directory bindings. It preserves the original paths, native session IDs, and project checkout registrations. The database keeps recoverable source records and migration exceptions in `migration_recovery`. Existing notes and generated context files remain in their directories. The pre-upgrade backup remains the supported way to open the data in an older build.

To start with empty Nitra metadata, stop the current backend and launch Nitra with `--data` pointing to a new directory. This starts a separate profile. Existing Git directories and agent history stay in their own locations. Nitra can still discover provider history when you use the same agent profile.

## Intentionally retained identifiers

| Identifier | Reason |
| --- | --- |
| `WorktreeHub`, `~/.local/share/worktree-hub`, `worktree-hub.db` | Legacy source directories and the stable SQLite filename |
| `dev.work-hub.desktop` and `.preview` | Stable desktop identity and preview isolation |
| Backend protocol/authentication identifiers and WSL helper paths | Cross-process compatibility |
| `yolu_assistant`, `yolu_search_short_terms`, legacy credential, draft, Engram and delivery keys | Preserve saved sessions, SQLite triggers, credentials, unsent drafts, memory lookup and delivery deduplication |
| `workhub:*` storage keys, events, CSS and `WorkHub*` internal interfaces | Existing preferences, drafts and frontend/backend integration |
| `WORK_HUB_*` / `WORKTREE_HUB_*` environment variables | Script compatibility; Windows signing prefers `NITRA_WINDOWS_CERTIFICATE_THUMBPRINT` |

The rename does not relocate repositories or worktrees.
