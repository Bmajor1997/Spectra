# Group conversations

Master brief §13 (agent console) and §17 (Communication workspace) and the
Guardian addendum §6 ask for group conversations: the developer writing to
several agents at once, and agents answering one another. A group is the
developer plus two to four agent sessions (Claude Code, Codex, or several
sessions of either) in one worktree.

![A group of three agents, held by Guardian on its fifth turn](media/group-conversation.png)

## Using it

1. In **Communication**, choose **Group** next to Claude Code and Codex.
2. **Agents, in turn order.**
   - Pick two to four sessions.
   - Spectra suggests sessions that have no transcript yet.
   - If you pick one that has a conversation, the form says that the group starts a new session there.
3. **Purpose and objective.**
   - Choose a purpose: the same list as Relay.
   - Write a one-line objective.
4. **Rounds.** Choose one to three. One round is one turn per agent.
5. **Message.** Write your message (up to 6,000 characters) and press **Send to the group…**.
6. **Approve in Guardian's window.**
   - The window quotes your message and lists the agents and the number of runs.
   - It says whether the runs are isolated or unsandboxed.
   - It asks once for the whole group, not for each message.

![Guardian's approval for a group](media/group-approval.png)

**Turns.**
- Your message goes to the first agent.
- When an agent replies, Spectra gives the next agent every message it has not yet received, in order: yours and the other agents'.
- So each agent hears the whole conversation, even though it takes only one turn per round.
- An agent's later turns continue its own session.

**Reading the thread.**
- The thread shows your messages and each agent's reply, read from that agent's own transcript.
- **Transcript** opens the agent's session. It shows the exact prompt each turn carried, labelled "Relay · conversation N".
- A collapsed summary answers who, what, why, where, how and what next.

**When the rounds are used**, write a reply and approve it in Guardian's window. Your reply goes to the first agent again, after what the others said since its last turn. A group can take up to 48 turns in total.

## What Guardian enforces

The group's runs and the decisions about them are native: `spectra-core` `guardian::talk` and `Guardian::open_group` and `continue_group`, with the commands in `src-tauri/src/talks.rs`. The web page proposes a group, and only Guardian's window approves it.

**Authorization**
- **Approval.** One approval covers one message and its rounds. Every later message from you needs its own approval.
- **Developer messages.** They enter a group only after that approval. They are labelled "You (the developer)", and the prompt tells each agent that only those messages come from the developer.
- **Exact turns.** Every turn's prompt is built natively. Guardian admits a run only if its prompt, recipient and source are exactly the turn it prepared:
  - a reply may start only the turn of the agent after its sender;
  - a turn with no source run may only be the prepared developer turn for the first agent, and only once.
  - A direct prompt that imitates the group envelope is refused.
- **Communication is not execution.** The prompt says the group authorizes discussion only.
  - Each run keeps the agent's own sandbox and permission settings.
  - Anything Spectra does for an agent still needs its own Guardian authorization.
  - Group turns are not linked to an assignment on the board.

**Screening**
- Every agent reply is screened by the same fixed rules as pair conversations ([GUARDIAN.md](GUARDIAN.md#agent-conversations-through-relay)), the last reply of a round included.
- A high or critical finding holds the group. The reply is not carried, the thread marks it, and the group cannot be continued.
- Lower findings are carried and shown on the turn.

**Limits**
- **One at a time.** One conversation, pair or group, runs per worktree. A busy agent cannot join.
- **Size.** Guardian admits prompts up to 32,000 characters. If a turn would exceed that, Spectra halves the longest quoted message, and marks it "shortened by Spectra: the rest is in CL-01's transcript".
- **Ending.** A group ends when:
  - its rounds are used;
  - 30 minutes pass;
  - a turn fails, with the reason shown;
  - a message is held;
  - you press **Stop group**, which also stops the running turn;
  - any emergency stop, worktree stop, quarantine, release or policy change happens.
- **Continuing.** A group can be continued only if the worktree's branch, commit and protection mode are unchanged.

**Journal.** `group-request`, `group-denied`, `group-open` and `group-continue` record the developer's decisions. Each turn is recorded with the same `talk-turn`, `talk-held` and `talk-stopped` entries as pairs.

## Verification

**Unit tests**
- `crates/spectra-core/tests/group.rs`, through Guardian's real request, admit and finish:
  - each agent hears everything since its last turn, and never its own reply;
  - continuing resumes the first agent's session and gives it what it missed, then your message;
  - only the prepared developer turn can start without a source run, and only once;
  - a reply can start only the next agent's turn;
  - invalid groups are refused: one or five agents, duplicates, another worktree, a cloud provider, a bad purpose, objective, rounds or message, a secret in the message, a busy agent, a second conversation;
  - a dangerous reply holds the group, and a held group cannot continue;
  - a running group cannot be continued, and neither can one whose worktree changed;
  - a stop ends the group;
  - long replies are shortened to fit and say so.
- The `talk.rs` unit tests check the group envelope's quoting and turn order. The existing pair tests still pass.
- Vitest (`agents/talks.test.ts`) covers:
  - the summary;
  - the order of the thread, built from transcripts;
  - parsing session labels;
  - picking free sessions.

**Linux desktop under Xvfb: a synthetic local check**
- **Setup.** The `claude` and `codex` on PATH were stub scripts that print the CLIs' stream formats. The worktree was a disposable repository in monitored mode. No real agent or provider was involved.
- **First message.** A group of CL-01, CX-01 and CL-02 was approved once. Three turns ran with no further windows.
- **What each agent received.** The prompts the stubs received show that:
  - CX-01 received the developer's message and CL-01's reply;
  - CL-02 received all three;
  - none received its own reply.
- **Reply.** A reply was approved once. CL-01 continued its session (`--resume`) and received CX-01's and CL-02's replies, then the developer's message.
- **Hold.** CX-01's next reply contained `--dangerously-skip-permissions`. Guardian held the group, the reply was not carried, the thread marked it, and a security notice appeared.
- **Stop.** In a second group, **Stop group** during a slow turn stopped that run. The group ended "Stopped by you" and could still be continued.
- **Offline profile.** The first attempt ran in the offline profile, where the stub CLIs cannot start. The group ended, and the reason is now shown instead of a generic message.

**Not tested**
- With signed-in Claude Code or Codex.
- In the offline profile with real CLIs.
- On Windows or macOS.

## Not done

- **Your message while a group is talking.** You can reply only after the group ends or after you stop it.
- **Ordering.** Agents speak in a fixed rotation. No agent can address another directly or skip its turn.
- **Persistence.** Group records live in memory, like pair conversations, and end when Spectra closes. The agents' transcripts follow the persistent-history work.
