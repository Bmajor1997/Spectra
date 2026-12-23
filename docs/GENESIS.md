# Editor Genesis

Editor Genesis (master brief §12) shows the repository's files and folders as they are created, changed, renamed and deleted, while Spectra runs. Open it from the sidebar.

![Editor Genesis comparing a change with the last commit](media/genesis-compare.png)

## What it does

- **Watches the repository on screen.** When a repository is opened, Spectra walks it every 1.5 seconds with Live Explorer's rules: `.gitignore`, the default exclusions (`node_modules`, `target`, `.git` and the rest) and your index rules. Each walk compares every file's size, modification time and content hash with the previous walk. Files over 1 MiB are compared by size and time only. Symbolic links are listed but never followed or read. Up to four repositories opened in this launch are watched; opening a fifth stops the one watched longest.
- **Records each change.** These are recorded:
  - created files and folders;
  - changed files;
  - deleted files and folders;
  - renames. A deleted file and a new file with the same content are one rename. A folder whose files all moved under the same names is one folder rename.

  Changes found in the same walk are grouped, so a burst of files written together appears as one group. The first walk is where watching starts and records nothing.
- **Keeps the text of each version.** For text files up to 512 KiB, the text after each change is kept, and a renamed file keeps its versions. Binary files, files that are not UTF-8, links and larger files are recorded without text, and the change says why. Versions are kept in memory only, within 48 MiB per repository. The oldest versions that are not a file's latest are dropped first; if many files change, the oldest latest versions go too, and a comparison then says "No longer kept (memory limit)" rather than comparing with the last commit. Nothing is written to disk, and history ends when Spectra closes. The newest 5,000 changes are listed.
- **Says who wrote it, when Spectra knows.** A change is labelled with the writer Spectra saw report a write to that file in the 30 seconds before it (or up to 3 seconds after, since the walk can run first):
  - an agent run started from Spectra ("Claude Code · CL-01");
  - a session outside Spectra reported by hooks you installed ("Codex (session outside Spectra)");
  - your own save in Spectra's editor ("You, saved in Spectra").

  Otherwise it says "Not reported by an agent Spectra sees". The label is inferred from these reports. It is not proof: anything else writing the same file in that window gets the same label.
- **Live, Pause and Return to Live.** While live, the newest changed file is shown as it changes. Pause holds the list still. New changes are counted ("Paused · 3 new changes") and added on Return to Live. Choosing an older change pauses the view, so inspecting history is not interrupted.
- **Compares.** Compare shows the change in Monaco's diff editor against one of:
  - the version Spectra saw before it in this launch;
  - for the first change Spectra sees to a file, the file in the last commit (`git show HEAD:<path>`, text up to 512 KiB);
  - nothing, for a new file.

  Text shows the version on its own, or, for a deletion, the last text seen. Filter by path narrows the list.
- **Keeps Live Explorer current.** A walk that creates, deletes or renames something rescans the repository, so stars appear and disappear without reopening it. Changed files light up as activity.
- **Opens the file.** "Open current file" opens the file as it is now in a Live Explorer source panel. There you can edit and save it with the existing safeguards:
  - Guardian asks before a save;
  - the version check refuses to overwrite a file that changed on disk since you opened it;
  - unsaved edits are never replaced.

![An agent's writes attributed in Editor Genesis](media/genesis-agent.png)

## What it does not do

- It is not an operating-system file watcher: changes are found by walking, so a change can take up to a walk interval to appear. If a file changes twice within one interval, only the second text is seen. A walk that takes long is not repeated back to back: the pause is the longer of 1.5 s and four times the last walk.
- Walks stop at 20,000 entries. The page then says so, and changes beyond the limit are not seen.
- History is for this launch only, and in memory only.
- Agents in the offline profile work on an isolated copy of the repository, so their writes do not reach the folder Spectra walks. Editor Genesis shows them only once the changes are applied to the worktree. In monitored mode agents write the worktree directly, and their writes appear as they happen.
- It is not a separate IDE. Editing, tabs, search within files, diff views, conflict-safe saving and language servers live in the source panel. They are described in [FEATURE_STATUS.md](FEATURE_STATUS.md#editor-tabs-and-search-within-files).
- The browser development build does not watch anything; the page says that Editor Genesis needs the desktop app.

## How it is built

- `spectra-core/src/genesis.rs` contains the walk (`Snapshot::scan`), the comparison (`diff`), the history with its version budget (`Genesis`) and the committed text (`committed`). It has unit tests for:
  - creation, change and deletion with linked versions;
  - file and folder renames;
  - 25 files written at once;
  - identical new files not mistaken for a move;
  - ignored, binary, large and linked files;
  - committed text, including refusing paths outside the repository.
- `src-tauri/src/genesis.rs` runs one walker thread per watched repository and sends `genesis-changes` to the main window only. The commands `genesis_watch`, `genesis_version` and `genesis_committed` resolve the repository from Spectra's own list, never from a path the page sends. Detached panels cannot call them.
- `src/state/genesis.ts` holds the changes per repository, Pause and Return to Live, the attribution window and the rescan. `src/ui/Genesis.tsx` is the page. It is loaded on demand, like the source panel, so Monaco stays out of the main bundle.

## Verification

- **U:** 7 Rust unit tests (`genesis.rs`) and 5 Vitest tests (`genesis.test.ts`: attribution, pause and return, rescans).
- **Cost:** measured on a generated tree of 20,000 files (the limit). In a release build the first walk took 209 ms and later walks 99 ms, so at the 1.5 s interval it costs about 7% of one CPU core. On this project's own checkout (378 indexed entries) a walk took 3 ms.
- **D (Linux desktop under Xvfb, disposable repository, stand-in CLI):** these were checked:
  - a folder and three files written at once (one group);
  - a file ignored by `.gitignore` left out;
  - a binary file recorded without text;
  - two edits to one file (the second compared with the first);
  - the first edit compared with the last commit;
  - a file rename and a folder rename, each as one change;
  - a deletion;
  - Pause with "1 new change" waiting, then Return to Live;
  - a monitored-mode agent run creating a folder and a file and editing it, each labelled "Claude Code · CL-01";
  - a save in the source panel, after Guardian's approval, labelled "You, saved in Spectra";
  - Live Explorer's file count following creations and deletions.

  The same run showed the offline-profile limit above: the stand-in CLI could not start offline, and the approval dialog states that offline runs use an isolated copy.
- **Not tested:** Windows and macOS, network drives, repositories near the 20,000-entry limit in the desktop app, and real Claude Code or Codex writing files (the stand-in CLI reports writes the same way).
