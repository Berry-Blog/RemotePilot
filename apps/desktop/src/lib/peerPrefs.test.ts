import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPeerPrefs, savePeerPrefs } from "./peerPrefs";

describe("peerPrefs", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("saves and reloads per-peer preferences independently", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });

    expect(loadPeerPrefs("123 456 789")).toEqual({});
    savePeerPrefs("123 456 789", { quality: "best", fps: 90, sharpen: "strong", i444: true });
    savePeerPrefs("987654321", { quality: "low", fps: 30, fit: "original" });

    expect(loadPeerPrefs("123456789")).toEqual({ quality: "best", fps: 90, sharpen: "strong", i444: true });
    expect(loadPeerPrefs("987 654 321")).toEqual({ quality: "low", fps: 30, fit: "original" });

    savePeerPrefs("123456789", { resolution: { width: 1920, height: 1080 } });
    expect(loadPeerPrefs("123456789")).toEqual({
      quality: "best",
      fps: 90,
      sharpen: "strong",
      i444: true,
      resolution: { width: 1920, height: 1080 },
    });
  });

  it("migrates v1 prefs once and resets stale i444 to false so GPU H.265 stays default", () => {
    const store = new Map<string, string>();
    store.set("remotepilot.peerPrefs.v1", JSON.stringify({ "111222333": { quality: "best", fps: 60, i444: true } }));
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
    expect(loadPeerPrefs("111 222 333")).toEqual({ quality: "best", fps: 60, i444: false });
  });
});
