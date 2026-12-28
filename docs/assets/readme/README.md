# Nitra README media

Capture the real desktop app in English. Use the light theme throughout, with the same window proportions, font scale, and sample repositories. Keep the full window whenever possible. Use a wide enough window to keep Run Center beside a conversation. Avoid decorative frames, heavy cropping, captions over controls, and simulated UI.

## Capture list

Start with P0. Use a disposable API repository and a small client project. Reproduce an expired-token bug, investigate it with Codex, and update the client with Cursor Agent. Let each agent work in its own checkout. Use real results and requests.

| File | Priority | Pixels | Length | Size goal | Placement and shot |
| --- | --- | --- | --- | --- | --- |
| `hero.png` | P0 | 2400×1500 | Still | ≤2 MB | Opening preview. Show the full window, multiple run states, and an active conversation with a readable reply. |
| `run-center.gif` | P0 | 1440×900 | 8–15 s | <5 MB | Run Center. Start with parallel activity, inspect a permission request, make a decision, and show a completed run. |
| `parallel-agents.png` | P0 | 2400×1500 | Still | ≤2 MB | Split panes. Show Codex investigating the API beside Cursor Agent updating the client. Keep agent names and paths visible. |
| `projects.png` | P0 | 2400×1500 | Still | ≤2 MB | Project details. Show the original branch and a second worktree, the file tree, and changed files. |
| `bot.gif` | P0 | 1440×900 | 10–15 s | <5 MB | Bot. Send the investigation request, show the delegated conversation in Run Center, then return to the result. |
| `tasks.png` | P1 | 2400×1500 | Still | ≤2 MB | Issue workflow. Create a linked task and capture its issue reference, project, agent, and worktree selection. |
| `review.png` | P1 | 2400×1500 | Still | ≤2 MB | Git review. Keep the conversation beside a short diff, changed files, and staging controls. |
| `demo.mp4` | P1 | 1920×1080 | 60–90 s | ≤25 MB | Below the hero. Show delegation, parallel work, an approval, test evidence, and human review before committing. |
| `social-preview.png` | P1 | 1280×640 | Still | <1 MB | Repository sharing card. Pair the approved icon and Nitra wordmark with a legible detail of Run Center. |

Use lowercase filenames with hyphens exactly as listed. Compress PNGs losslessly. Trim idle time and reduce GIF frame rate before reducing text clarity. Keep the first frame informative and let the final state linger. Avoid rapid flashing. Use H.264 for the MP4 and prefer GitHub-hosted video for larger recordings. Keep source recordings outside Git. No Git LFS or new tooling is required.

## Privacy check

Use a clean profile and turn off notifications. Check filenames, branch names, paths, tabs, prompts, diffs, logs, terminal history, and audio. Remove real names, email addresses, API keys, access tokens, private repository URLs, internal addresses, customer data, personal paths, unpublished code, and sensitive terminal output. Review every frame and strip identifying metadata before uploading. Recapture with sanitized data if in doubt.

## Enable a preview

1. Place the final file in this directory. In the [root README](../../../README.md), find `NITRA_MEDIA_START: hero` or the corresponding filename without its extension.
2. Leave the metadata and `NITRA_MEDIA_END` comments intact. Remove only the standalone `<!--` and `-->` surrounding the middle HTML paragraph. Confirm the English alt text matches the capture.
3. For the demo, the middle paragraph links to a local MP4. If hosting separately, replace its destination with the verified GitHub video URL before enabling it. Test playback while signed out.
4. Commit the README and any local asset together. Preview the branch on GitHub in light and dark modes, at desktop and phone widths. Check image loading, contrast, legibility, animation, links, and spacing. Review the rendered repository landing page again after merge.

## Update the social preview

Follow the [brand reference](../../brand/nitra/README.md). Use the approved icon, center the wordmark against it, and keep important content away from the edges. Check the card at thumbnail size. The social preview has no inline README slot.

With repository admin access, open **Settings → General → Social preview → Edit**, upload `social-preview.png`, and check the resulting preview. Replacing a file in Git alone does not update the repository setting.
