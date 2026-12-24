import { afterEach, describe, expect, it, vi } from "vitest";
import { Conversation } from "../agents/conversation";
import { bridge, type HistoryRecord } from "../bridge";
import {
  MAX_SAVED,
  appended,
  connect_history,
  no_conversations_note,
  repo_of,
  sender,
  to_records,
  useHistory,
} from "./history";

const saved: HistoryRecord[] = [
  { at: 1, speaker: "human", kind: "prompt", text: "earlier", runId: 3 },
];

describe("conversation history", () => {
  it("records only what the transcript shows", () => {
    const c = new Conversation();
    c.prompt(7, "r1", "codex", "Explain", 10);
    c.note("codex", "file", "edit src/a.ts", "src/a.ts", 11);
    expect(to_records(c.entries)).toEqual([
      { at: 10, speaker: "human", kind: "prompt", text: "Explain", runId: 7 },
      {
        at: 11,
        speaker: "codex",
        kind: "file",
        text: "edit src/a.ts",
        path: "src/a.ts",
      },
    ]);
  });

  it("adds only entries after the last one looked at", () => {
    const c = new Conversation();
    c.prompt(1, "r1", "codex", "before", 1);
    const cut = c.entries.at(-1)!.id;
    c.prompt(2, "r1", "codex", "after", 2);
    const next = appended({ records: [], last: cut }, c.entries);
    expect(next.records.map((r) => r.text)).toEqual(["after"]);
    expect(next.last).toBe(c.entries.at(-1)!.id);
    expect(appended(next, c.entries)).toEqual(next);
  });

  it("keeps who sent a prompt that the user did not type", () => {
    const c = new Conversation();
    c.prompt(1, "r", "codex", "typed", 1);
    c.prompt(2, "r", "codex", "relayed", 2, undefined, "Relay · conversation 3");
    expect(to_records(c.entries).map(sender)).toEqual(["You", "Relay · conversation 3"]);
  });

  it("derives the repository from an address", () => {
    expect(repo_of("r0123456789abcdef/CL-01")).toBe("r0123456789abcdef");
  });
});

describe("saving switched off", () => {
  const repo = "r0123456789abcdef";
  const key = `${repo}/CX-01`;
  const setup = () => {
    vi.useFakeTimers();
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
    Object.defineProperty(bridge, "canSaveHistory", {
      value: true,
      configurable: true,
    });
    const load = vi.spyOn(bridge, "load_history").mockResolvedValue({});
    const write = vi.spyOn(bridge, "save_history").mockResolvedValue();
    useHistory.setState({
      enabled: true,
      off: [],
      saved: new Map(),
      written: new Map(),
      error: null,
    });
    return { load, write };
  };
  const at = (t: number) => (vi.setSystemTime(t), t);
  const texts = (write: ReturnType<typeof setup>["write"]) =>
    write.mock.calls.at(-1)![2].map((r) => r.text);
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("never writes lines from while it was off, even when no save ran while it was off", async () => {
    const { write } = setup();
    const c = new Conversation();
    at(1000);
    useHistory.getState().set_enabled(false);
    c.prompt(1, repo, "codex", "secret while off", at(1500));
    at(2000);
    useHistory.getState().set_enabled(true); // No save ran in between.
    c.prompt(2, repo, "codex", "after", at(2500));
    expect(await useHistory.getState().save(key, c)).toBe(true);
    expect(texts(write)).toEqual(["after"]);
    write.mockRejectedValueOnce(new Error("disk full"));
    expect(await useHistory.getState().save(key, c)).toBe(false);
  });

  it("keeps lines saved before it was turned off", async () => {
    const { write } = setup();
    const c = new Conversation();
    c.prompt(1, repo, "codex", "A", at(1000));
    expect(await useHistory.getState().save(key, c)).toBe(true);
    at(2000);
    useHistory.getState().set_enabled(false);
    c.prompt(2, repo, "codex", "B", at(2500));
    expect(await useHistory.getState().save(key, c)).toBe(true);
    at(3000);
    useHistory.getState().set_enabled(true);
    c.prompt(3, repo, "codex", "C", at(3500));
    expect(await useHistory.getState().save(key, c)).toBe(true);
    expect(texts(write)).toEqual(["A", "C"]);
  });

  it("saves a line recorded just before it was turned off once it is back on", async () => {
    const { write } = setup();
    const c = new Conversation();
    const listeners = new Set<() => void>();
    const stop = connect_history(
      (l) => (listeners.add(l), () => listeners.delete(l)),
      () => new Map([[key, c]]),
    );
    c.prompt(1, repo, "codex", "final words", at(1000));
    listeners.forEach((l) => l());
    at(1500);
    useHistory.getState().set_enabled(false); // before the one-second flush
    await vi.advanceTimersByTimeAsync(1000);
    expect(write).not.toHaveBeenCalled();
    useHistory.getState().set_enabled(true); // no further change to the conversation
    await vi.advanceTimersByTimeAsync(1000);
    expect(texts(write)).toEqual(["final words"]);
    stop();
  });

  it("appends this launch after saved lines and keeps the newest", async () => {
    const { load, write } = setup();
    const other = "rfedcba9876543210"; // not loaded yet in this file
    load.mockResolvedValueOnce({
      [`${other}/CX-01`]: Array.from({ length: MAX_SAVED }, (_, i) => ({
        ...saved[0],
        at: i,
      })),
    });
    const c = new Conversation();
    c.prompt(1, other, "codex", "now", at(1000));
    expect(await useHistory.getState().save(`${other}/CX-01`, c)).toBe(true);
    const out = write.mock.calls.at(-1)![2];
    expect(out).toHaveLength(MAX_SAVED);
    expect(out[0].text).toBe("earlier");
    expect(out.at(-1)?.text).toBe("now");
  });

  it("keeps written lines after the live transcript has dropped them", async () => {
    const { write } = setup();
    const c = new Conversation();
    c.prompt(1, repo, "codex", "A", at(1000));
    // Prompts are always kept in the live transcript; agent messages are dropped past its limit.
    c.note("codex", "message", "reply A", undefined, at(1100));
    expect(await useHistory.getState().save(key, c)).toBe(true);
    at(2000);
    useHistory.getState().set_enabled(false);
    for (let i = 0; i < 700; i++)
      c.note("codex", "message", `off ${i}`, undefined, at(2100 + i));
    at(3000);
    useHistory.getState().set_enabled(true);
    c.prompt(2, repo, "codex", "C", at(3500));
    expect(c.entries.some((e) => e.text === "reply A")).toBe(false);
    expect(await useHistory.getState().save(key, c)).toBe(true);
    expect(texts(write)).toEqual(["A", "reply A", "C"]);
  });

  it("a cancelled delete keeps the loaded lines, so nothing is written twice", async () => {
    const { load, write } = setup();
    vi.spyOn(bridge, "clear_history").mockRejectedValueOnce(
      new Error("Cancelled"),
    );
    const c = new Conversation();
    c.prompt(1, repo, "codex", "A", at(1000));
    expect(await useHistory.getState().save(key, c)).toBe(true);
    // On disk now: A. A reload would return it as earlier history.
    load.mockResolvedValue({ [key]: write.mock.calls.at(-1)![2] });
    await expect(
      useHistory.getState().clear(repo, new Map([[key, c]])),
    ).rejects.toThrow("Cancelled");
    c.prompt(2, repo, "codex", "B", at(2000));
    expect(await useHistory.getState().save(key, c)).toBe(true);
    expect(texts(write)).toEqual(["A", "B"]);
  });

  it("writes one conversation one save at a time, newest last", async () => {
    const { write } = setup();
    let finish: () => void = () => {};
    write.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    const c = new Conversation();
    c.prompt(1, repo, "codex", "A", at(1000));
    const first = useHistory.getState().save(key, c);
    c.prompt(2, repo, "codex", "B", at(2000));
    const second = useHistory.getState().save(key, c);
    await vi.advanceTimersByTimeAsync(0);
    expect(write).toHaveBeenCalledTimes(1); // the second waits for the first
    finish();
    expect(await first).toBe(true);
    expect(await second).toBe(true);
    expect(write).toHaveBeenCalledTimes(2);
    expect(texts(write)).toEqual(["A", "B"]);
  });

  it("saves lines held back by the delete confirmation once it is cancelled", async () => {
    const { write } = setup();
    let answer: (ok: boolean) => void = () => {};
    vi.spyOn(bridge, "clear_history").mockImplementationOnce(
      () =>
        new Promise(
          (resolve, reject) =>
            (answer = (ok) =>
              ok ? resolve() : reject(new Error("Cancelled"))),
        ),
    );
    const c = new Conversation();
    const listeners = new Set<() => void>();
    const stop = connect_history(
      (l) => (listeners.add(l), () => listeners.delete(l)),
      () => new Map([[key, c]]),
    );
    const deleting = useHistory.getState().clear(repo, new Map([[key, c]]));
    c.prompt(1, repo, "codex", "final words", at(5000));
    listeners.forEach((l) => l());
    await vi.advanceTimersByTimeAsync(1000);
    expect(write).not.toHaveBeenCalled(); // held back while the confirmation is open
    answer(false);
    await expect(deleting).rejects.toThrow("Cancelled");
    await vi.advanceTimersByTimeAsync(1000); // no further change to the conversation
    expect(texts(write)).toEqual(["final words"]);
    stop();
  });

  it("a delete during a pending load stops that load and its save from bringing lines back", async () => {
    const { load, write } = setup();
    let finish: (v: Record<string, HistoryRecord[]>) => void = () => {};
    load.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    const clear_disk = vi.spyOn(bridge, "clear_history").mockResolvedValue();
    const c = new Conversation();
    c.prompt(1, repo, "codex", "live", at(1000));
    const pendingSave = useHistory.getState().save(key, c);
    await useHistory.getState().clear(repo, new Map([[key, c]]));
    finish({ [key]: saved });
    expect(await pendingSave).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(clear_disk).toHaveBeenCalled();
    expect(useHistory.getState().saved.get(repo)?.size).toBe(0);
  });
});

describe("Overview note with no conversations", () => {
  it("says conversations are saved on this device only while saving is on", () => {
    expect(no_conversations_note(true)).toContain("saved on this device");
    expect(no_conversations_note(true)).not.toContain("until Spectra closes");
    expect(no_conversations_note(false)).toContain(
      "kept only until Spectra closes",
    );
    expect(no_conversations_note(false)).not.toContain("saved on this device");
  });
});
