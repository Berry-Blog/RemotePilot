// Mirrors src-tauri/src/security.rs::check_password_strength so the UI can guide before submit.
// The Rust check is authoritative.

import { getLang } from "./i18n";

export function passwordStrength(pw: string): { ok: boolean; hint: string } {
  const zh = getLang() === "zh-CN";
  if (!pw) {
    return {
      ok: false,
      hint: zh ? "至少 12 位，需包含大写字母、小写字母、数字、符号中的至少 3 种。" : "At least 12 characters, mixing letters, digits and symbols.",
    };
  }
  const n = [...pw].length;
  if (n < 12) {
    return {
      ok: false,
      hint: zh ? `密码长度不足，还差 ${12 - n} 位（需至少 12 位且包含 3 种以上字符类型）。` : `${12 - n} more character${n === 11 ? "" : "s"} needed.`,
    };
  }
  if (pw.length > 128) {
    return {
      ok: false,
      hint: zh ? "密码长度不能超过 128 位。" : "Use at most 128 characters.",
    };
  }
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  if (classes < 3) {
    return {
      ok: false,
      hint: zh ? "复杂度不足：请至少混用大写字母、小写字母、数字、符号中的 3 种。" : "Mix at least three of: lowercase, uppercase, digits, symbols.",
    };
  }
  return { ok: true, hint: zh ? "强密码，符合安全要求，可点击保存。" : "Strong password." };
}
