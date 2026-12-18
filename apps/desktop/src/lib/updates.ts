// Update status text (Settings › About, Diagnostics). Kept out of UpdateCard.tsx for unit tests.
import type { UpdateStatus } from "../components/UpdateCard";

/** One line for Settings and Diagnostics: where the update stands. */
export function updateLine(s: UpdateStatus, lang: "zh-CN" | "en" = "en"): string {
  if (lang === "zh-CN") {
    const parts = [s.version ? `发现新版本 ${s.version}。` : `RemotePilot ${s.current} 已是最新版本。`];
    if (s.rollout) parts.push(`版本 ${s.rollout.version} 正在灰度推送中（已覆盖 ${s.rollout.percent}% 设备）。`);
    if (s.phase === "staged") parts.push("已下载并完成签名校验。");
    if (s.phase === "halted") parts.push("该版本发布已被管理员暂停。");
    if (s.stale) parts.push("更新索引信息已过期。");
    return parts.join(" ");
  }
  const parts = [s.version ? `Version ${s.version} is available.` : `Tether ${s.current} is up to date.`];
  if (s.rollout) parts.push(`${s.rollout.version} is rolling out (${s.rollout.percent} % of devices so far).`);
  if (s.phase === "staged") parts.push("Downloaded and verified.");
  if (s.phase === "halted") parts.push("The release was halted by your administrator.");
  if (s.stale) parts.push("Update information is out of date.");
  return parts.join(" ");
}
