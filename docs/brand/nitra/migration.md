# Nitra installation and data

Nitra uses the application ID `dev.nitra.desktop`. It starts with its own profile and never imports another application's profile automatically. Install it in a separate application directory.

| Platform | Default profile |
| --- | --- |
| macOS and Linux | `~/.local/share/nitra` |
| Windows | `%LOCALAPPDATA%\nitra-data` |

The main database is `nitra.db`. Use `--data` for a separate profile and `--root` to override the default worktree root (`~/workspaces`). On macOS, Preview uses `dev.nitra.desktop.preview` with an optional label suffix and separate data and worktree directories.

## Upgrades and backups

Finish active operations and choose **Settings → Remote access → Stop service** before replacing Nitra or copying its entire profile. Stop custom profiles separately. Back up repositories, worktrees and external agent data independently. Separate application IDs do not isolate shared files or agent accounts.

On macOS replace Nitra.app. On Windows extract the complete release and run `Upgrade.cmd` to verify the files, back up the Nitra installation and default profile, and install the update. On Linux install the new DEB or replace the AppImage.

For a manual transfer, work from a backup and verify projects, session bindings and history before retiring the source. Keep referenced paths available. Do not transfer runtime locks or service discovery files.
