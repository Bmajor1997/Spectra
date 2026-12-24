# Command palette and global search

The search box in the title bar is the one way in (master brief §34). It searches files, text, agents,
conversations, assignments, incidents and commands.

| Key | Searches |
|---|---|
| Ctrl+K, Ctrl+Shift+P, or the box | Everything (inside the code editor, Ctrl+K stays with the editor's own chords) |
| Ctrl+P, or `/` outside text fields | Files and folders. Tab changes between the two |
| Ctrl+Shift+F | The text of files, in its own panel, which stays open while you follow its matches. **Find “…” in the text of files** in the results leads there too |

![Global search finding the repository's assignments](media/global-search.png)

## Origin

The palette itself was first built in PR #17 (off `main`, still open). This
branch carries the same `CommandPalette.tsx`, `palette.ts` and
`palette.test.ts`, from #17's last palette commit. It also carries #17's
changes to the app, top bar and styles, ported by hand because the stack's
`App.tsx` has changed since. It does not rebuild the palette.

## Commands

As in #17, the palette offers:
- navigation;
- star modes, labels, motion and contrast;
- layouts;
- the agent console and "Ask" drafts (nothing is sent until you press Send);
- problems and checks;
- opening another repository;
- fuzzy file and folder search.

It never sends to an agent, writes to Git or stops agents: those keep their
confirmations in their own panels.

New in this branch:
- **Go to** each workspace (only those that work, and only in layouts with
  the sidebar);
- **Return to Live** while in Replay;
- **Setup guide**, which resumes onboarding.

## Global search

Typing also searches what Spectra holds for the open repository, at most five hits of each kind:

| Kind | Source | Matches | Opens |
|---|---|---|---|
| Agent | Agent sessions in the console this launch | Fuzzy on the name, for example "CL-01" | The session |
| Conversation | Prompts, replies, results and errors in those sessions (as kept: at most 600 entries per repository) | Every word of the query, newest first, with a one-line excerpt | The session |
| Assignment | The Assignment Board, read when the palette opens | Fuzzy on the title (ranked first), or every word in title and objective | Mission Control |
| Incident | Guardian's activity feed for this launch, high or critical, or incident, quarantine, emergency stop or policy violation | Every word in category, outcome, who, severity and resource | Guardian, Threats and Incidents |

Files and folders come from the existing path search.
- Order: commands whose title contains the query, then files, then search hits.
  Commands matched only by scattered letters come last.
- From Ambient or Compact, choosing a hit that opens a page switches to Standard first.
- Search only reads. Conversations and incidents are what this launch holds. The
  [activity timeline](TIMELINE.md) keeps the longer record, and its page has its own search.

## Verification

- Unit tests:
  - `palette.test.ts`, from #17;
  - `globalSearch.test.ts`:
    - an empty query;
    - every-word conversation matching, newest first;
    - assignment ranking by title over objective;
    - sessions;
    - incidents only, never routine activity;
    - per-kind cap and excerpts;
    - parsing of conversation keys.
- Linux desktop under Xvfb, after one stub Claude Code run:
  - "parser" listed the reply and the prompt as conversation hits, above commands matched only by scattered letters;
  - Enter opened the CL-01 session;
  - "size" listed the board's four assignments with their status, and Enter opened Mission Control;
  - "go to" listed the working workspaces.
  - One problem was found and fixed: before, scattered-letter command matches ("Open another repository…" for "parser") ranked above real hits.
- Not exercised on the desktop:
  - incident hits (no incident this launch);
  - agent-name search;
  - Ambient and Compact.
- Not run on Windows or macOS.
