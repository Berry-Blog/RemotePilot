import { afterEach, describe, expect, it, vi } from "vitest";
import { loadServerPresets, removeServerPreset, saveServerPresets, upsertServerPreset } from "./servers";

describe("server presets", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("adds, updates, persists and removes server presets", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });

    let list = upsertServerPreset([], { name: "SG Node", server: "sg.example.com", relay: "sg.example.com", key: "pub1" });
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe("SG Node");

    list = upsertServerPreset(list, { id: list[0].id, name: "SG Fast", server: "sg.example.com", relay: "", key: "pub1", latencyMs: 42 });
    expect(list).toHaveLength(1);
    expect(list[0].latencyMs).toBe(42);

    saveServerPresets(list);
    expect(loadServerPresets()).toEqual(list);

    list = removeServerPreset(list, list[0].id);
    expect(list).toHaveLength(0);
  });
});
