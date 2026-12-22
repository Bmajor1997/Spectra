import { afterEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  invoke.mockReset();
});

describe("desktop bridge", () => {
  it("asks the shell for the launch repository once, so a replayed mount gets the same result", async () => {
    // The shell's `initial_repository` consumes the launch path: a second call answers null.
    let launch: { repoId: string } | null = { repoId: "r1" };
    invoke.mockImplementation(async () => {
      const r = launch;
      launch = null;
      return r;
    });
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const { bridge } = await import("./index");
    expect(bridge.kind).toBe("tauri");
    const [a, b] = await Promise.all([
      bridge.openInitial(),
      bridge.openInitial(),
    ]);
    expect(a).toEqual({ repoId: "r1" });
    expect(b).toEqual({ repoId: "r1" });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("initial_repository", undefined);
  });
});
