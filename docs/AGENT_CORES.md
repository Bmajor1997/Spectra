# Agent Cores and the Guardian Core

How agents and Guardian look, move and answer on the map. Code: `src/render/cores/`, `src/scene/flight.ts`, `src/agents/presence.ts`, `src/state/guardian.ts`.

![Every agent state, large and at the size of the map](media/agent-core-states.png)

*Drawn by the app's own renderer from its own table of states. The states are set by hand for this picture.*

## What is drawn

- **An agent is a small point of light:** a white heart, rays in its own colour and a little dust. Codex is electric blue with fine needles, Claude Code copper and amber with curling wisps, so the two differ without colour too.
- **Guardian is a silver light over three flat rings** beside the root star. It never travels.
- **Its name is always beside it:** `CX-01`, `CL-01`, `Guardian`, with the state in words when there is one to say. The name is a button.
- They stay small: 9.5 to 20 px in radius, 6 px from far away. The files are the map.
- Spectra has no licence to use the makers' logos, so none are drawn. A further agent needs an entry in `identity` (`src/theme.ts`) and nothing else here.

## Agent states

`sessionView` in `src/agents/presence.ts` decides; the first that applies wins. `AGENT_LOOK` in `look.ts` says how it looks. Each differs from the others without colour and without motion, which a test checks.

| State | Comes from | Looks |
|---|---|---|
| Quarantined | Guardian's report. "Still running" is said if it is | Closed in Guardian's silver containment, lock; does not move |
| Blocked | Guardian holds a reply in its conversation, its own or its partner's | Dim, `!`; the card says which message |
| Communicating | A message was just carried between two agents | Both meet halfway, pulse in step, and return |
| Waiting | A permission request, or its partner's turn in a conversation | Slow pulse, `…`; the card says for what |
| Working | A run is going | Brightest |
| Unknown | Guardian's report cannot be read | Dark disc, loose dashes, `?` |
| Stopped | Stop all agents, or its last run was stopped | Dark disc, square |
| Paused | This worktree is stopped | Dim, pause sign |
| Failed | Its last run failed | Dim, `×`; the card has the error |
| Completed | Its last run ended well less than 20 seconds ago. It does not mean the changes are right | One ring that leaves, check mark |
| Idle | None of these | Calm light |

## Guardian's states

![Every Guardian state](media/guardian-core-states.png)

`guardianView` in `src/state/guardian.ts` decides, most serious first. **Only *ready* and *monitoring* are calm, and only when the report and the activity feed were both read.** The core shows what Guardian's records say. It protects nothing itself, and a drawing is no proof that something is enforced: `docs/GUARDIAN.md` and the Rust tests cover that.

| State | When |
|---|---|
| Unavailable | The report or the feed could not be read: no light, loose dashes |
| Failure | A stop signal was not confirmed (`signal-unconfirmed`) and that very run is still in the report |
| Containing | A quarantined session still has a run |
| Critical | The audit journal does not match its checkpoint, until that is accepted (`auditMismatch` in the report) |
| Recovering | A release or resume waits for your approval |
| Contained | A quarantine, and none of its runs is left |
| Investigating | The same, while you have the incidents open |
| Warning | A held conversation, a refusal in the last five minutes, or a run still going after a stop |
| Approval | An approval waits for you |
| Halted | Stop all agents, or this worktree is stopped, and no run is left |
| Recovered | A hold was released or dispatch resumed in the last 20 seconds |
| Monitoring | Managed runs are going. In monitored mode it says "unsandboxed, not contained" |
| Ready | None of these |

The web build has no Guardian and draws none. Ambient and Compact always show the live map, also while Replay is the open workspace.

## Movement

![One flight through two stops, and its tail](media/agent-core-moving.png)

- An agent goes only to files its session reported, in that order, and to a meeting and back. Nothing else moves it.
- It sets off on a sweeping curve, passes through the stops in between without halting or turning sharply, and settles. With more stops ahead it hurries; past four it leaves out the oldest.
- **The tail is the path it flew.** Its points are recorded along the curve in steps of 20 ms, however slow the frames are, so a J leaves a J. Strands part and dust stays behind as it fades, from the far end, within 1.9 seconds. At rest there is none, and nothing ever joins two files or two agents permanently.
- Cores at rest that would cover each other move apart on screen. The most pressing one keeps its place.
- **Reduced motion or paused animation:** no travel, tail, pulse or drift. An agent is at its next file at once, and signs and words carry every state.

## What you can do

| | Agent | Guardian |
|---|---|---|
| Point at it, or focus its name | Card: state and why, last file, latest entry, assignment | Card: what it says |
| Click, Enter | Opens its session | Opens the page its state is about |
| Double-click, F | Brings the view to it | Whole map |
| Right-click, Shift+F10 | Menu: session, where it is, its file, assignments, its incident, stop its run | Menu: its pages |


## Files in an incident

While an agent is quarantined, each file its run reported changing has a red diamond and its name, in every view but Replay. A diamond, so that it is not told from Guardian's silver rings by colour alone. They are what the agent reported, not what was checked: the incident's card says so, and says when nothing is known. Clicking Guardian, or the agent's **Show the incident in Guardian**, goes to that card.

## Many agents and distance

Past six, agents too close to tell apart share a core with a ring in each one's colour and a name like `CL ×3 · CX ×2`. Stopped and paused ones share only with their like. Quarantined, failed, blocked, unknown and communicating ones, and Guardian, always keep their own. From far away names shorten to who it is, unless there is something to say. At most 24 agents are drawn, quarantined and working ones first.

## Views

Agents: full light. Guardian: its own core is larger, agents calmer. Review: calmer still, since the changed files are the news. **Replay** draws agents and Guardian from the record up to its cursor (`past` in `src/state/playback.ts`) and nothing live; a file since deleted shows at its nearest folder.

## Tokens

`identity` and `core` in `src/theme.ts` hold the colours, sizes, ring, glow, rays, pulse, and tail length, width and time. Name colours are `--core-claude`, `--core-codex`, `--core-guardian` and `--tag-bg` in `src/shell.css`. High contrast strengthens the rings.

## Cost

Agents are one instanced draw call and their tails another; Guardian is a third. Buffers are allocated once for 24 agents and freed with the map.

Measured in this repository's Linux container **without a graphics card** (the processor draws every pixel), 1440 × 900, 148 files, 4 seconds each, development build. Runs differ by about 30 %, so only large differences mean anything. **Not measured: a real graphics card, Windows or macOS.**

| | Before: frames/s | After: frames/s | Before: script per frame | After | Before: memory | After |
|---|---|---|---|---|---|---|
| No agents | 30 | 31–34 | 1.4 ms | 1.4–1.5 ms | 15.1 MB | 15.2 MB |
| 2 at rest | 30 | 29–32 | 1.5 ms | 1.6–1.8 ms | 15.4 MB | 15.5 MB |
| 2 moving | 33 | 24–28 | 1.6 ms | 2.3–3.4 ms | 15.5 MB | 16.0 MB |
| 24 at rest | 21 | 21–25 | 3.2 ms | 3.0–3.6 ms | 16.6 MB | 16.5 MB |
| 24 all moving | 26 | 16–23 | 3.7 ms | 3.9–7.2 ms | 16.8 MB | 17.0–17.6 MB |

## Seen in the desktop app

![Two agents meeting while Spectra carries a message, and both after Stop all agents](media/agent-core-desktop.png)

Linux desktop under Xvfb with stand-in agent programs: travel with its tail, completed, a real group conversation (both meet, then one works while the other waits), Stop all agents, resume. Not reached there and shown only with test states: quarantine, blocked, failed, a held conversation, and Guardian's incident states. Before and after: [agent-core-before-after.png](media/agent-core-before-after.png).

## Checks

- Vitest: states and their order, Guardian's levels, looks that differ without colour, one path without halts or sharp turns, bounded tails, sharing, Replay, freed buffers.
- `npm run e2e:cores` (in CI): names, travel and rest, meeting and return, card, menu, keyboard, Guardian's states, 24 agents from afar, five hundred moves, reduced motion, Replay. It puts test states into the app's own stores.
