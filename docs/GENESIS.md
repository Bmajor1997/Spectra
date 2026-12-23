# Editor Genesis

Editor Genesis (master brief §12) shows the repository's files and folders as they are created, changed, renamed and deleted, while Spectra runs. Open it from the sidebar.

![Editor Genesis comparing a change with the last commit](media/genesis-compare.png)

## What it does

- **Watches the repository on screen.** The open repository is watched through the operating system (the same watcher that rescans Live Explorer). When it reports a change, after 400 ms of quiet, Spectra walks the repository at once; while the OS watches it, Spectra also walks it every 15 s in case a change was missed. Other repositories opened in this launch, or one the OS refused to watch, are walked every 1.5 seconds. A walk uses Live Explorer's rules: `.gitignore`, the default exclusions (`node_modules`, `target`, `.git` and the rest) and your index rules. Each walk compares every file's size, modification time and content hash with the previous walk. Files over 1 MiB are compared by size and time only. Symbolic links are listed but never followed or read. Up to four repositories opened in this launch are watched; opening a fifth stops the one watched longest.
- **Records each change.** These are recorded:
  - created files and folders;
  - changed files;
  - deleted files and folders;
  - renames. A deleted file and a new file with the same content are one rename. A folder whose files all moved under the same names is one folder rename.

  Changes found in the same walk are grouped, so a burst of files written together appears as one group. The first walk is where watching starts and records nothing.
- **Keeps the text of each version.** For text files up to 512 KiB, the text after each change is kept, and a renamed file keeps its versions. Binary files, files that are not UTF-8, links and larger files are recorded without text, and the change says why. Versions are kept in memory within 48 MiB per repository. The oldest versions that are not a file's latest are dropped first; if many files change, the oldest latest versions go too, and a comparison then says "No longer kept" rather than comparing with the last commit. The newest 5,000 changes are listed.
- **Keeps history across launches.** Each repository's changes and the newest of their versions are saved on this device and shown again the next time you open the repository. Changes from an earlier launch are marked "earlier launch" and dated.
  - **Where:** one file per repository, `genesis/<repository id>.json` in Spectra's local data folder (on Linux `~/.local/share/<app id>/genesis/`). It is written atomically and, on Unix, readable by your user account only.
  - **When:** at most every 10 s while there are new changes, when a repository stops being watched, and when Spectra exits. If Spectra is ended abruptly, changes from the last 10 to 15 seconds may be missing.
  - **Limits:** 5,000 changes and 16 MiB of text per repository (the newest text is kept), files of at most 40 MiB, and 16 repositories: saving a seventeenth deletes the one saved longest ago.
  - **Credentials:** text that looks like it holds a credential (Guardian's check: keys, tokens, passwords assigned in text, URLs with a user and password) is kept in memory for the launch but never saved. Its change is saved without text.
  - **Checked on load:** a saved file is read like any input. Paths must be plain relative paths, notes must be known, and text must fit the limits; anything else is dropped. A file that cannot be read is reported on the page and never overwritten. Clearing it starts saving again.
  - **Between launches:** changes made while Spectra is closed are not recorded. A file that changed in between is no longer linked to its saved text: its next change is compared with the last commit.
  - **Clear history…** deletes the repository's saved file and the history shown, after a native confirmation. Cancel keeps both. It does not change the repository's files.
- **Says who wrote it, when Spectra knows.** A change is labelled with the writer Spectra saw report a write to that file in the 30 seconds before it (or up to 3 seconds after, since the walk can run first):
  - an agent run started from Spectra ("Claude Code · CL-01");
  - a session outside Spectra reported by hooks you installed ("Codex (session outside Spectra)");
  - your own save in Spectra's editor ("You, saved in Spectra").

  Otherwise it says "Not reported by an agent Spectra sees". The label is inferred from these reports. It is not proof: anything else writing the same file in that window gets the same label.
- **Live, Pause and Return to Live.** While live, the newest changed file is shown as it changes. Pause holds the list still. New changes are counted ("Paused · 3 new changes") and added on Return to Live. Choosing an older change pauses the view, so inspecting history is not interrupted.
- **Compares.** Compare shows the change in Monaco's diff editor against one of:
  - the version Spectra saw before it, in this launch or saved from an earlier one;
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

- The operating system only says that something changed; what changed is found by walking. If a file changes twice before the next walk, only the second text is seen. A walk that takes long is not repeated back to back: after each walk Spectra waits four times as long as it took, even when the OS reports changes all the time.
- Walks stop at 20,000 entries. The page then says so, and changes beyond the limit are not seen.
- Changes made while Spectra is closed are not recorded, and saved history is a convenience record, not audit evidence: anyone with access to your user account can edit or delete the file. Guardian's journal stays the audit record.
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
- `spectra-core/src/genesis_store.rs` saves, loads and deletes the per-repository files. `Genesis::saved` and `Genesis::restore` decide what is saved and check what is read back. Unit tests cover a restart that continues numbering and links the next change to the saved text, a file changed while closed, credential-looking text left out, the text limit, a hand-edited file with unsafe paths and oversized text, an unreadable file, and the 16-repository limit.
- `src-tauri/src/genesis.rs` runs one walker thread per watched repository, saves its history and sends `genesis-changes` to the main window only. The commands `genesis_watch`, `genesis_version`, `genesis_committed` and `genesis_clear` resolve the repository from Spectra's own list, never from a path the page sends. Detached panels cannot call them.
- `src/state/genesis.ts` holds the changes per repository, Pause and Return to Live, the attribution window and the rescan. `src/ui/Genesis.tsx` is the page. It is loaded on demand, like the source panel, so Monaco stays out of the main bundle.

## Verification

- **U:** Rust unit tests in `genesis.rs` (8), `genesis_store.rs` (5) and the desktop `genesis.rs` (6, two of them for saving, restoring, clearing and an unreadable saved file), and 7 Vitest tests (`genesis.test.ts`: attribution, pause and return, rescans, clearing).
- **Cost:** measured on a generated tree of 20,000 files (the limit). In a release build the first walk took 209 ms and later walks 99 ms, so at the 1.5 s interval it costs about 7% of one CPU core; while the OS watches the repository, a quiet repository is walked every 15 s instead. On this project's own checkout (378 indexed entries) a walk took 3 ms.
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
- **D, history across launches (Linux desktop under Xvfb, disposable repository):**
  - a created and a changed file were saved within 10 s, to an owner-only (0600) file;
  - Spectra was then ended without a clean exit, so only the periodic save counted;
  - after relaunching, both changes were listed as "earlier launch", and a new edit was compared with the text saved before the restart ("Before (seen earlier)");
  - Clear history… showed the native confirmation; Cancel kept the file, and OK deleted it and emptied the page.

  ![Changes from an earlier launch, and a new edit compared with saved text](media/genesis-restored.png)

  The save on a clean exit is covered by a unit test only (`save_all`), not by the desktop check.
- **Not tested:** Windows and macOS, network drives, repositories near the 20,000-entry limit in the desktop app, and real Claude Code or Codex writing files (the stand-in CLI reports writes the same way).

## Operating-system watching (folded in from #16)

Checked on the Linux desktop under Xvfb, by logging every time the repository's `src` folder was opened for reading:
- with nothing changing, it was read once in 15 s (the safety-net walk);
- a file created at 21.98 s was walked at 22.38 s, 400 ms later, and shown in Editor Genesis with the explorer's file count updated;
- the next walk came 15 s after that.

Tests: `the_os_watcher_wakes_a_walk_and_covered_repositories_are_walked_less` (a woken walk in under 1.5 s, none on the 1.5 s schedule while covered, back to 1.5 s when coverage moves) and `genesis.test.ts` (the explorer rescan is left to the OS watcher while it is on). Not checked on Windows or macOS, where `notify` uses ReadDirectoryChangesW and FSEvents.
