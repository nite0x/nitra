<p align="center">
  <img src="web/nitra.png" width="96" height="96" alt="Nitra">
</p>

<h1 align="center">Nitra</h1>

<p align="center">
  <strong>Your command center for AI coding agents.</strong>
</p>

<p align="center">
  Run multiple coding agents in parallel, manage Git worktrees,
  delegate tasks, and review changes in one local-first desktop app.
</p>

<p align="center">
  <a href="https://github.com/nite0x/nitra/releases">Releases</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="https://github.com/nite0x/nitra/issues">Issues</a>
</p>

<!-- NITRA_MEDIA_START: hero
Asset: docs/assets/readme/hero.png
Type: Screenshot
Priority: P0
Recommended size: 2400x1500
Description: Capture the English desktop window with Run Center beside an active conversation.
-->

<!--
<p align="center">
  <img
    src="docs/assets/readme/hero.png"
    alt="Nitra Run Center with multiple coding agents and an active conversation"
    width="100%"
  >
</p>
-->

<!-- NITRA_MEDIA_END: hero -->

<!-- NITRA_MEDIA_START: demo
Asset: docs/assets/readme/demo.mp4
Type: Video
Priority: P1
Recommended size: 1920x1080
Recommended duration: 60-90 seconds
Description: Record a project walkthrough from delegation to review. Prefer a verified GitHub-hosted video link for large files.
-->

<!--
<p align="center">
  <a href="docs/assets/readme/demo.mp4">Watch the Nitra workflow demo (MP4)</a>
</p>
-->

<!-- NITRA_MEDIA_END: demo -->

## Why Nitra?

One agent is fixing an API bug. Another is updating the client. While you review a diff in another repository, a third agent sits idle, waiting for permission to run a test.

Nitra works with the coding agents you already use. Keep their conversations together, give each change its own checkout, and see which runs need a decision. When a test fails, jump straight to the conversation that ran it.

**Run agents in parallel. Stay in control. Ship with confidence.**

## Core features

### See every agent at a glance

**Run Center** shows activity across projects and connected environments. Filter by agent or status to find pending approvals, unanswered questions, failed runs, and finished work.

- Check the current action and recent steps, or expand reported subagent activity.
- Answer a question or review an approval request from the board.
- Open a card to return to the exact turn in its conversation.

<!-- NITRA_MEDIA_START: run-center
Asset: docs/assets/readme/run-center.gif
Type: GIF
Priority: P0
Recommended size: 1440x900
Recommended duration: 8-15 seconds
Description: Show parallel runs, an approval decision, and completion.
-->

<!--
<p align="center">
  <img
    src="docs/assets/readme/run-center.gif"
    alt="Two agents running while a developer reviews an approval request in Run Center"
    width="100%"
  >
</p>
-->

<!-- NITRA_MEDIA_END: run-center -->

### Work with multiple agents side by side

Split the window horizontally or vertically into up to six conversation panes by default. Keep the API fix in one pane and the client update in another. Preview files, run a check in the embedded terminal, or resume a native session where the agent supports it.

<!-- NITRA_MEDIA_START: parallel-agents
Asset: docs/assets/readme/parallel-agents.png
Type: Screenshot
Priority: P0
Recommended size: 2400x1500
Description: Show different agents working on related tasks in adjacent panes.
-->

<!--
<p align="center">
  <img
    src="docs/assets/readme/parallel-agents.png"
    alt="Codex investigating an API bug beside Cursor Agent updating the client"
    width="100%"
  >
</p>
-->

<!-- NITRA_MEDIA_END: parallel-agents -->

### Give each task its own working directory

Register a Git repository as a project. Use the current checkout, select an existing worktree, or create one from a chosen base. Two agents can edit the same file on separate branches without overwriting each other's working copies.

Attach other repositories or local directories in the same environment. Check each path, branch, and access level before sending a prompt. Closing a conversation leaves its worktree in place.

<!-- NITRA_MEDIA_START: projects
Asset: docs/assets/readme/projects.png
Type: Screenshot
Priority: P0
Recommended size: 2400x1500
Description: Show worktrees, branch names, files, and changes in project details.
-->

<!--
<p align="center">
  <img
    src="docs/assets/readme/projects.png"
    alt="Project checkouts with separate Git branches and file changes"
    width="100%"
  >
</p>
-->

<!-- NITRA_MEDIA_END: projects -->

### Delegate work through a single assistant

**Nitra Bot** keeps a continuous conversation across the projects you allow. Describe the change or investigation. With a tool-capable Bot, Nitra matches a registered local project, selects an execution agent and asks about unresolved choices in the conversation. Changes use a new worktree by default.

> Ask Codex to investigate why expired tokens return HTTP 500 on the local `main` branch of the API project. Report the cause without editing files.

Bot delegates the assignment to a project conversation with its own history and permissions. Follow the run in Run Center, then return to Bot for the result or open the conversation to request a fix. Native subagents, when available, run within the coding agent's own session.

<!-- NITRA_MEDIA_START: bot
Asset: docs/assets/readme/bot.gif
Type: GIF
Priority: P0
Recommended size: 1440x900
Recommended duration: 10-15 seconds
Description: Delegate an investigation and follow the run through to its result.
-->

<!--
<p align="center">
  <img
    src="docs/assets/readme/bot.gif"
    alt="Nitra Bot delegating a project investigation tracked in Run Center"
    width="100%"
  >
</p>
-->

<!-- NITRA_MEDIA_END: bot -->

### From issue to implementation

Create a task directly or start from a synced GitHub or Linear issue. Set acceptance criteria, choose a project and checkout, assign an agent, and start the run.

Review the results before accepting the task. The external tracker owns the issue. Posting a comment or changing its status requires write permission and your confirmation.

<!-- NITRA_MEDIA_START: tasks
Asset: docs/assets/readme/tasks.png
Type: Screenshot
Priority: P1
Recommended size: 2400x1500
Description: Create a task from an issue and select a project, agent, and worktree.
-->

<!--
<p align="center">
  <img
    src="docs/assets/readme/tasks.png"
    alt="Issue-linked task with a project, agent, and worktree selected"
    width="100%"
  >
</p>
-->

<!-- NITRA_MEDIA_END: tasks -->

### Review changes before they ship

Open Git status alongside the conversation. Compare working tree and staged diffs, then stage or unstage selected files. Commit related files in batches and leave the rest for a separate review.

<!-- NITRA_MEDIA_START: review
Asset: docs/assets/readme/review.png
Type: Screenshot
Priority: P1
Recommended size: 2400x1500
Description: Show a conversation beside Git status, a diff, and file actions.
-->

<!--
<p align="center">
  <img
    src="docs/assets/readme/review.png"
    alt="Agent conversation alongside a file diff and Git staging controls"
    width="100%"
  >
</p>
-->

<!-- NITRA_MEDIA_END: review -->

## And more

| Feature | What you can do |
| --- | --- |
| Project memory | Save project conventions across managed local Codex conversations with Engram Core. |
| Personal memory | Ask Bot to remember a preference, then edit or remove it later. |
| Background services | Inspect tracked processes and available logs in Run Center. |
| Terminal sessions | Reconnect to a running shell while the backend stays up. |
| Browser access | Use the same projects and conversations in a browser. |
| WSL | Run Codex in a selected Linux distribution as a specific user on Windows. |
| Codex Cloud preview | Start or continue text conversations in an available cloud environment. |
| Appearance | Choose a theme and switch between English and Simplified Chinese. |

## Supported agents

| Agent | Integration | Setup |
| --- | --- | --- |
| OpenAI Codex | Codex CLI app server | Sign in with the Codex CLI. |
| Google Antigravity | Antigravity CLI over ACP | Authenticate with `agy`. |
| Cursor Agent | Cursor CLI over ACP | Run `cursor-agent login`. |
| Pi | Pi CLI in RPC mode | Configure credentials in Pi or save a provider API key in Settings. |
| OpenCode | OpenCode CLI over ACP | Configure a provider in OpenCode or import an OpenAI key through Settings with OpenCode 2. |

Antigravity, Cursor Agent, Pi, and OpenCode run on the local host. Only Codex supports conversations in a connected WSL environment. Session resume, approvals, and tool support vary by agent, version, and configuration.

Nitra can enforce per-directory access in managed Codex sessions only. Worktrees separate edits but do not sandbox an agent.

You can also run Claude Code in the terminal or [connect it over MCP](docs/guide.md#connect-an-agent-over-mcp) for read-only project information. It has no native conversation provider.

## Getting started

1. **Install Nitra.** Check [Releases](https://github.com/nite0x/nitra/releases) for a matching Nitra build. The older Yolu preview predates this workflow. For the current version, [run from source](#development).
2. **Connect an agent.** Install Git and a supported agent CLI where you work. Authenticate the CLI and choose your model in **Settings → Models and permissions**. You supply the account or API key and cover any provider charges.
3. **Open a project.** In **Projects**, register an existing Git repository.
4. **Start working.** Choose **New conversation**, select an agent and the current checkout or a worktree, then send a prompt. Open **Run Center** to follow progress.

Desktop packaging targets macOS Apple Silicon and Intel (DMG), Windows x64 (NSIS installer), and Linux x64 (DEB and AppImage). Packaged Nitra runs without the Node.js, Go, or Rust build toolchains. Agent CLIs have their own requirements.

### Headless quick start

Run Core with an authenticated agent CLI on the host. From a source checkout:

```bash
npm ci
npm run headless:build
# Example for Linux x64
bin/linux-amd64/nitra serve
```

In another terminal run `bin/linux-amd64/nitra pair` and enter the one-time code at `http://127.0.0.1:8765`. Use **Settings → Remote access** for desktop background mode. See [Web access and phone setup](docs/guide.md#browser-access) for project registration, configuration and HTTPS proxy instructions.

## How it works

```mermaid
flowchart TD
    I[Issue] --> T[Task]
    T -->|Start| C[Agent conversation]
    P[Project] -->|Start directly| C
    B[Bot] -->|Delegate| C
    C -->|Work in| W[Checkout or worktree]
    C -.->|Monitor in| R[Run Center]
    W --> D[Review changes]
    D --> G[Commit]
```

## Local-first & privacy

Nitra stores settings, project records, and a conversation index in a local SQLite database (`nitra.db`). Agents also maintain their own sessions and credentials.

Pi saves API keys in plain text in its local [authentication file](docs/guide.md#configure-pi-and-opencode). When saving an OpenAI key, clear the preselected OpenCode option to keep the key in Pi alone.

Prompts and project context can reach your configured providers under their data policies. Codex Cloud runs remotely. Automatic conversation titles can trigger an [additional model request](docs/session-titles.md).

A [paired browser](docs/guide.md#browser-access) can direct agents to modify local projects. Use a dedicated HTTPS origin for remote devices and keep the privileged desktop endpoint private. Remote MCP is configured separately. Review its management permissions and Bot project access before authorizing a client.

## Development

The Tauri desktop app uses a React and TypeScript frontend, a Go backend, and SQLite.

Install Git, Node.js 22.12 or later, npm, Go 1.26.12 or later, Rust (CI uses 1.95.0), and the platform dependencies in the [development guide](docs/development.md#prerequisites).

```bash
git clone https://github.com/nite0x/nitra.git
cd nitra
npm ci
npm run desktop:dev
```

## Documentation

| Document | Topics |
| --- | --- |
| [User guide](docs/guide.md) | Installation, agent setup, workflows, and backups |
| [Development guide](docs/development.md) | Local builds, testing, and packaging |
| [Documentation index](docs/README.md) | Architecture, integrations, and release checks |
| [Security policy](SECURITY.md) | Vulnerability reporting and sensitive data |

## Contributing

Use [Issues](https://github.com/nite0x/nitra/issues) for bug reports and feature requests. Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request. For vulnerabilities, follow the [security policy](SECURITY.md) and keep exploit details private.

## License

Copyright 2026 Nitra contributors.

Unless otherwise noted, this project is licensed under the [Apache License 2.0](LICENSE). Third-party components retain their own licenses and copyright notices.
