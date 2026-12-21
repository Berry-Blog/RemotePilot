import { describe, expect, it } from "vitest";
import { classifyInSessionNotice } from "./sessionNotice";

describe("classifyInSessionNotice", () => {
  it("handles privacy mode success and failure replies without terminating video", () => {
    const on = classifyInSessionNotice("custom-nocancel", "Privacy mode", "Enter privacy mode", true);
    expect(on).toMatchObject({ kind: "privacy", active: true });

    const off = classifyInSessionNotice("custom-nocancel", "Privacy mode", "Exit privacy mode", true);
    expect(off).toMatchObject({ kind: "privacy", active: false });

    const peerExit = classifyInSessionNotice("custom-error", "Privacy mode", "Peer exit", true);
    expect(peerExit).toMatchObject({ kind: "privacy", active: false });

    const failed = classifyInSessionNotice("custom-error", "Privacy mode", "Failed", true);
    expect(failed).toMatchObject({ kind: "privacy", active: false });
    expect(failed?.zh).toContain("RemotePilot");

    // Fatal takeover by another connection still passes through as null.
    expect(classifyInSessionNotice("error", "Privacy mode", "Someone turns on privacy mode, exit", true)).toBeNull();
  });

  it("handles virtual display unsupported/driver errors as non-fatal notices", () => {
    const oldWin = classifyInSessionNotice("nook-nocancel-hasclose", "Virtual display", "idd_not_support_under_win10_2004_tip", true);
    expect(oldWin).toMatchObject({ kind: "vdd", active: false });
    expect(oldWin?.zh).toContain("虚拟显示器");

    const noDrv = classifyInSessionNotice("nook-nocancel-hasclose", "Virtual display", "Failed to plug in virtual display: Driver inf file not found.", true);
    expect(noDrv).toMatchObject({ kind: "vdd", active: false });
    expect(noDrv?.zh).toContain("驱动");
  });

  it("keeps other custom/nook in-session boxes non-fatal while passing real connection errors through", () => {
    expect(classifyInSessionNotice("custom-error", "Audio", "No device", true)).toMatchObject({ kind: "toast" });
    expect(classifyInSessionNotice("error", "Connection failed", "Reset by the peer", true)).toBeNull();
    expect(classifyInSessionNotice("custom-error", "Login", "Denied", false)).toBeNull();
  });
});
