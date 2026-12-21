/**
 * Classify host `msgbox` events during a live remote session so non-fatal feature notifications
 * (Privacy Screen, Virtual Display, custom status/error boxes) NEVER replace the live desktop
 * canvas with the fullscreen black error overlay.
 */

export type InSessionNotice =
  | { kind: "privacy"; active: boolean; zh: string; en: string }
  | { kind: "vdd"; active: boolean; zh: string; en: string }
  | { kind: "toast"; zh: string; en: string };

export function classifyInSessionNotice(
  type: string,
  title: string,
  text: string,
  everConnected: boolean,
): InSessionNotice | null {
  const lowTitle = (title || "").toLowerCase();
  const lowText = (text || "").toLowerCase();

  // Privacy mode replies from vendor/rustdesk/src/client/io_loop.rs (`handle_back_msg_privacy_mode`).
  // Only `PrvOnByOther` (`type === "error"`, "Someone turns on privacy mode, exit") actually terminates the session.
  if (lowTitle === "privacy mode") {
    if (type === "error" && lowText.includes("someone turns on privacy mode")) return null;
    if (lowText === "enter privacy mode") {
      return {
        kind: "privacy",
        active: true,
        zh: "隐私屏已开启：对方物理显示器已黑屏（断开连接或对方按 Ctrl+P 自动恢复）",
        en: "Privacy screen enabled on remote monitor (press Ctrl+P on remote or disconnect to restore).",
      };
    }
    if (lowText === "exit privacy mode") {
      return {
        kind: "privacy",
        active: false,
        zh: "隐私屏已关闭，对方屏幕恢复显示",
        en: "Privacy screen disabled; remote monitor restored.",
      };
    }
    if (lowText === "peer exit" || lowText === "turned off") {
      return {
        kind: "privacy",
        active: false,
        zh: "对方已关闭隐私屏",
        en: "Remote side turned off privacy screen.",
      };
    }
    if (lowText === "peer denied") {
      return {
        kind: "privacy",
        active: false,
        zh: "对方权限设置不允许开启隐私屏",
        en: "Remote device permissions do not allow privacy screen.",
      };
    }
    if (lowText.includes("unsupported") || lowText.includes("not supported") || lowText.includes("2004")) {
      return {
        kind: "privacy",
        active: false,
        zh: "隐私屏暂不支持：需要远程电脑为 Windows 10 2004 及以上并升级至最新 RemotePilot",
        en: "Privacy screen requires Windows 10 2004+ and latest RemotePilot on the remote PC.",
      };
    }
    const detail = text && lowText !== "failed" ? `（${text}）` : "";
    return {
      kind: "privacy",
      active: false,
      zh: `隐私屏开启失败：请将远程电脑升级至最新版 RemotePilot（需 Windows 10 2004+）${detail}`,
      en: `Privacy screen failed: update RemotePilot on the remote PC (Windows 10 2004+ required)${text && lowText !== "failed" ? ` (${text})` : ""}.`,
    };
  }

  // Virtual display replies from vendor/rustdesk/src/server/connection.rs (`toggle_virtual_display`).
  if (lowTitle === "virtual display") {
    if (lowText.includes("idd_not_support_under_win10_2004")) {
      return {
        kind: "vdd",
        active: false,
        zh: "虚拟显示器不可用：请将远程电脑升级至最新版 RemotePilot（需 Windows 10 2004+ 及虚拟屏驱动）",
        en: "Virtual display unavailable: update RemotePilot on the remote PC (requires Windows 10 2004+ and IDD driver).",
      };
    }
    if (lowText.includes("driver") || lowText.includes("inf") || lowText.includes("plug in") || lowText.includes("plug out")) {
      return {
        kind: "vdd",
        active: false,
        zh: "虚拟显示器不可用：远程电脑未安装虚拟显示器驱动（需在被控端安装系统服务及 IDD 驱动）",
        en: "Virtual display unavailable: no virtual display driver installed on the remote PC.",
      };
    }
    return {
      kind: "vdd",
      active: false,
      zh: `虚拟显示器提示：${text}`,
      en: `Virtual display: ${text}`,
    };
  }

  // Any other non-fatal in-session custom / nook notification while connected must stay a toast,
  // never tearing down the live desktop picture.
  if (everConnected && (type.startsWith("custom-") || type.startsWith("nook-"))) {
    const msg = title ? `${title}: ${text}` : text;
    return { kind: "toast", zh: msg, en: msg };
  }

  return null;
}
