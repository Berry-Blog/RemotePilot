import { createContext, useContext, useEffect, useMemo, useState } from "react";
import qrcode from "qrcode-generator";
import { Activity, Gauge, Info, KeyRound, Lock, Monitor, Moon, Network, Palette, Plus, RefreshCw, Shield, Sun, Trash2, Video, X } from "lucide-react";
import { api, invoke, type Status } from "../lib/ipc";
import { loadServerPresets, removeServerPreset, saveServerPresets, upsertServerPreset, type ServerPreset } from "../lib/servers";
import { practiceLine, type AgentAnswer } from "../lib/agent";
import { errorText, isHidden, isLocked, isOn, usePolicy } from "../lib/policy";
import { Diagnostics } from "./Diagnostics";
import { updateApi, updateLine, type UpdateStatus } from "../components/UpdateCard";
import { getThemePref, setThemePref, type ThemePref } from "../lib/theme";
import { Button, IconButton, Modal, SELECTED, Segmented, TextField, Toggle, useToast } from "../components/ui";
import { useMode } from "../lib/mode";
import { passwordStrength } from "../lib/security";
import { recordingsApi, retentionText, uploadText, type RecordingsState } from "../lib/recordings";
import { useLang, type Lang } from "../lib/i18n";

type Section = "security" | "access" | "display" | "recording" | "appearance" | "network" | "diagnostics" | "about";

const NAV_ITEMS: { id: Section; zh: string; en: string; icon: typeof Shield }[] = [
  { id: "security", zh: "安全设置", en: "Security", icon: Shield },
  { id: "access", zh: "无人值守", en: "Unattended access", icon: KeyRound },
  { id: "display", zh: "显示与性能", en: "Display & performance", icon: Gauge },
  { id: "recording", zh: "录屏设置", en: "Recording", icon: Video },
  { id: "appearance", zh: "外观与语言", en: "Appearance", icon: Palette },
  { id: "network", zh: "网络设置", en: "Network", icon: Network },
  { id: "diagnostics", zh: "诊断信息", en: "Diagnostics", icon: Activity },
  { id: "about", zh: "关于", en: "About", icon: Info },
];

/** The Settings dialog's toast, for the option controls inside it. */
const Notify = createContext<(m: string) => void>(() => {});

function useOption(key: string, def = "") {
  const [v, setV] = useState(def);
  const notify = useContext(Notify);
  useEffect(() => {
    api.getOption(key).then((x) => setV(x || def)).catch(() => {});
  }, [key, def]);
  const set = (nv: string) => {
    setV(nv);
    api.setOption(key, nv === def ? "" : nv).catch((e) => {
      notify(errorText(e));
      api.getOption(key).then((x) => setV(x || def)).catch(() => {});
    });
  };
  return [v, set] as const;
}

function Managed() {
  const { t } = useLang();
  return (
    <span className="mt-1 inline-flex items-center gap-1 text-footnote text-muted">
      <Lock size={12} /> {t("由组织策略托管", "Managed by your organisation")}
    </span>
  );
}

/** Policy feature gate: hidden features are not rendered, locked ones are disabled with a badge. */
function Row({ title, desc, feature, children }: { title: string; desc?: string; feature?: string; children: React.ReactNode }) {
  const eff = usePolicy();
  if (feature && isHidden(eff, feature)) return null;
  const locked = !!feature && isLocked(eff, feature);
  return (
    <div className="flex items-center gap-6 border-b border-hairline py-4 last:border-0">
      <div className="min-w-0 flex-1">
        <div className="text-callout font-medium text-ink">{title}</div>
        {desc && <div className="mt-0.5 text-caption leading-relaxed text-muted">{desc}</div>}
        {locked && <Managed />}
      </div>
      <fieldset disabled={locked} className={`min-w-0 ${locked ? "opacity-60" : ""}`}>
        {children}
      </fieldset>
    </div>
  );
}

function BoolOption({ k, f, title, desc }: { k: string; f: string; title: string; desc?: string }) {
  const [v, set] = useOption(k, "Y");
  return (
    <Row title={title} desc={desc} feature={f}>
      <Toggle label={title} checked={v !== "N"} onChange={(on) => set(on ? "Y" : "N")} />
    </Row>
  );
}

function Security() {
  const { t } = useLang();
  const [approve, setApprove] = useOption("approve-mode", "both");
  return (
    <>
      <div className="flex items-start gap-3 rounded-2xl bg-parchment p-4">
        <Lock size={16} className="mt-0.5 shrink-0 text-ok" />
        <div className="text-caption text-muted">
          <span className="font-semibold text-ink">{t("端到端加密始终开启。", "End-to-end encryption is always on.")}</span>{" "}
          {t(
            "每次会话都在两台设备之间端到端加密。无法建立加密的连接将被直接拒绝，中继服务器无法查看您的屏幕、按键或文件。",
            "Every session is encrypted between the two devices. Connections that cannot be encrypted are refused, and the relay server cannot see your screen, keystrokes or files.",
          )}
        </div>
      </div>
      <Row
        title={t("接入审批方式", "How others get in")}
        desc={t("选择外部发起连接时，需要点击接受、输入密码，或两者皆可。", "Choose whether incoming sessions need you to click Accept, a password, or either.")}
        feature="security.approve-mode"
      >
        <Segmented
          value={approve as "both" | "click" | "password"}
          onChange={setApprove}
          options={[
            { value: "both", label: t("两者均可", "Either") },
            { value: "click", label: t("仅点击接受", "Accept only") },
            { value: "password", label: t("仅密码验证", "Password only") },
          ]}
        />
      </Row>
      <BoolOption
        k="enable-keyboard"
        f="permission.control"
        title={t("允许远程控制", "Allow control")}
        desc={t("允许远端控制本机的鼠标和键盘。", "Remote users can use mouse and keyboard.")}
      />
      <BoolOption k="enable-clipboard" f="permission.clipboard" title={t("允许剪贴板同步", "Allow clipboard")} />
      <BoolOption k="enable-file-transfer" f="permission.file-transfer" title={t("允许文件传输", "Allow file transfer")} />
      <BoolOption k="enable-audio" f="permission.audio" title={t("共享本机音频", "Share audio")} />
      <BoolOption
        k="allow-remote-own-ui"
        f=""
        title={t("允许远程操作本软件窗口", "Allow remote control of RemotePilot windows")}
        desc={t("默认开启，允许远程点击、展开和操作对方电脑上的 RemotePilot 主界面及右侧悬浮条。", "Enabled by default so remote sessions can click and manage RemotePilot windows and the side tab.")}
      />
      <HealthAgentLine />
    </>
  );
}

function HealthAgentLine() {
  const [a, setA] = useState<AgentAnswer | null>(null);
  useEffect(() => {
    invoke<AgentAnswer>("health_agent_status").then(setA, () => {});
  }, []);
  const line = practiceLine(a);
  return line ? (
    <div data-testid="health-agent-line" className="border-b border-hairline py-4 text-caption leading-relaxed text-muted last:border-0">
      {line}
    </div>
  ) : null;
}

function Access({ status }: { status: Status | null }) {
  const { t } = useLang();
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [svcErr, setSvcErr] = useState<string | null>(null);
  const [verify, setVerify] = useOption("verification-method", "both");
  const eff = usePolicy();
  const st = passwordStrength(pw);
  const match = pw === pw2;
  return (
    <>
      <div className="rounded-2xl bg-parchment p-4 text-caption text-muted">
        {t("无人值守访问允许您使用固定密码随时连接本机，无需电脑前有人确认。", "Unattended access lets you reach this device any time with a permanent password, without anyone in front of it.")}
        {status &&
          !status.installed &&
          t(" 将 RemotePilot 安装为系统服务后，还可在锁屏界面及 UAC 管理员提示下进行控制。", " Installing RemotePilot as a service also lets you reach the sign-in screen and administrator prompts.")}
      </div>
      {isOn(eff, "security.permanent-password") ? (
        <Row title={t("固定访问密码", "Permanent password")} desc={st.hint} feature="security.permanent-password">
          <form
            className="flex w-[280px] flex-col gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                await api.setPermanentPassword(pw);
                setMsg({ ok: true, text: t("密码已保存。", "Password saved.") });
                setPw("");
                setPw2("");
              } catch (err) {
                setMsg({ ok: false, text: errorText(err) });
              }
            }}
          >
            <TextField
              type="password"
              autoComplete="new-password"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              placeholder={t("输入新密码（至少 12 位）", "New password")}
              aria-label={t("新密码", "New password")}
              className="!h-9"
            />
            <TextField
              type="password"
              autoComplete="new-password"
              value={pw2}
              onChange={(e) => setPw2(e.target.value)}
              placeholder={t("再次输入确认密码", "Repeat password")}
              aria-label={t("确认密码", "Repeat password")}
              aria-invalid={!!pw2 && !match}
              className={`!h-9 ${pw2 && !match ? "!border-danger" : ""}`}
            />
            <Button size="sm" variant="primary" type="submit" disabled={!st.ok || !match}>
              {t("保存密码", "Set password")}
            </Button>
            {msg && <div className={`text-footnote ${msg.ok ? "text-ok" : "text-danger"}`}>{msg.text}</div>}
          </form>
        </Row>
      ) : (
        !isHidden(eff, "security.permanent-password") && (
          <Row title={t("固定访问密码", "Permanent password")} desc={t("您的组织策略禁止在此设备设置固定密码。", "Your organisation does not allow a permanent password on this device.")}>
            <Managed />
          </Row>
        )
      )}
      <Row title={t("允许的密码类型", "Accepted passwords")} feature="security.verification-method">
        <Segmented
          value={verify as "both" | "use-temporary-password" | "use-permanent-password"}
          onChange={setVerify}
          options={[
            { value: "both", label: t("两者均可", "Both") },
            { value: "use-temporary-password", label: t("仅临时密码", "One-time") },
            { value: "use-permanent-password", label: t("仅固定密码", "Permanent") },
          ]}
        />
      </Row>
      <TwoFactor />
      {status && !status.installed && isOn(eff, "security.unattended") && (
        <Row
          title={t("安装为系统服务", "Install as service")}
          desc={t("随系统开机自启，无人登录时也可访问。需要管理员权限。", "Starts with the computer and stays reachable when nobody is logged in. Requires administrator rights.")}
          feature="security.unattended"
        >
          <div className="flex flex-col items-end gap-1">
            <Button
              size="sm"
              onClick={() => {
                setSvcErr(null);
                api.installService().catch((e) => setSvcErr(errorText(e)));
              }}
            >
              {t("安装服务", "Install")}
            </Button>
            {svcErr && <div className="text-footnote text-danger">{svcErr}</div>}
          </div>
        </Row>
      )}
    </>
  );
}

function Qr({ text, size = 168 }: { text: string; size?: number }) {
  const svg = useMemo(() => {
    const q = qrcode(0, "M");
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  }, [text]);
  return <div style={{ width: size, height: size }} className="overflow-hidden rounded-md bg-white p-1" dangerouslySetInnerHTML={{ __html: svg }} />;
}

function TwoFactor() {
  const { t } = useLang();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [uri, setUri] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [ask, setAsk] = useState(false);
  useEffect(() => {
    api.tfaEnabled().then(setEnabled).catch(() => setEnabled(false));
  }, []);
  const secret = uri ? new URLSearchParams(uri.split("?")[1] ?? "").get("secret") : null;
  return (
    <Row
      title={t("双因素认证 (2FA)", "Two-factor authentication")}
      desc={t("接入会话除密码外，还需身份验证器 App 生成的 6 位动态验证码。", "Incoming sessions also need a 6-digit code from an authenticator app.")}
    >
      {enabled ? (
        <div className="flex flex-col items-end gap-1">
          {ask ? (
            <div className="flex items-center gap-2">
              <span className="text-footnote text-muted">{t("确认关闭双因素认证？", "Turn off two-factor authentication?")}</span>
              <Button size="sm" variant="ghost" onClick={() => setAsk(false)}>
                {t("取消", "Cancel")}
              </Button>
              <Button
                size="sm"
                variant="danger"
                onClick={() => {
                  setAsk(false);
                  api.tfaDisable().then(
                    () => (setEnabled(false), setErr(null)),
                    (e) => setErr(errorText(e)),
                  );
                }}
              >
                {t("关闭", "Turn off")}
              </Button>
            </div>
          ) : (
            <Button size="sm" variant="danger" onClick={() => setAsk(true)}>
              {t("关闭", "Turn off")}
            </Button>
          )}
          {err && <div className="text-footnote text-danger">{err}</div>}
        </div>
      ) : uri ? (
        <form
          className="flex w-[280px] flex-col items-start gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api.tfaConfirm(code);
              setEnabled(true);
              setUri(null);
              setErr(null);
            } catch (x) {
              setErr(errorText(x));
            }
          }}
        >
          <Qr text={uri} />
          {secret && (
            <div className="text-footnote text-muted">
              {t("或手动输入密钥：", "Or enter the key ")}
              <span className="select-all font-mono text-ink">{secret}</span>
            </div>
          )}
          <TextField
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, ""))}
            placeholder={t("6 位验证码", "6-digit code")}
            aria-label={t("验证码", "Authenticator code")}
            className="!h-9 font-mono tracking-[0.3em]"
          />
          {err && <div className="text-footnote text-danger">{err}</div>}
          <div className="flex gap-2">
            <Button size="sm" type="button" onClick={() => setUri(null)}>
              {t("取消", "Cancel")}
            </Button>
            <Button size="sm" variant="primary" type="submit" disabled={code.length !== 6}>
              {t("验证并开启", "Verify and turn on")}
            </Button>
          </div>
        </form>
      ) : (
        <div className="flex flex-col items-end gap-1">
          <Button
            size="sm"
            variant="secondary"
            disabled={enabled === null}
            onClick={() =>
              api.tfaBegin().then(
                (u) => (setErr(null), setUri(u)),
                (e) => setErr(errorText(e)),
              )
            }
          >
            {t("配置 2FA", "Set up")}
          </Button>
          {err && <div className="text-footnote text-danger">{err}</div>}
        </div>
      )}
    </Row>
  );
}

function HomeView() {
  const { t } = useLang();
  const m = useMode();
  if (m.policy === "off") return null;
  return (
    <Row
      title={t("主界面模式", "Home view")}
      desc={t("高级模式展示全部托管主机，支持标签筛选、分组搜索与批量操作。", "Advanced shows all your hosts with search, tags, saved searches and sessions instead of the ID box and recent cards.")}
      feature="ui.advanced"
    >
      <Segmented
        value={m.mode}
        onChange={(v) => m.set(v)}
        options={[
          { value: "simple", label: t("标准模式", "Simple") },
          { value: "advanced", label: t("高级列表", "Advanced") },
        ]}
      />
    </Row>
  );
}

function DisplaySection() {
  const { t } = useLang();
  const [quality, setQuality] = useOption("image-quality", "best");
  const [codec, setCodec] = useOption("codec-preference", "auto");
  const [fps, setFps] = useOption("custom-fps", "60");
  const [i444, setI444] = useOption("i444", "");
  return (
    <>
      <div className="rounded-2xl bg-parchment p-4 text-caption leading-relaxed text-muted">
        <span className="font-semibold text-ink">{t("硬件加速已自动启用。", "Hardware acceleration is enabled automatically.")}</span>{" "}
        {t(
          "Windows 端优先使用 NVIDIA NVENC / Intel QSV 硬件编码与 WebCodecs GPU 低延迟解码；在无独显或虚拟机环境下自动平滑回退至 CPU 软件编解码。",
          "Windows prefers NVIDIA NVENC / Intel QSV hardware encoding and WebCodecs GPU low-latency decoding, falling back automatically to CPU encoding on GPU-less hosts.",
        )}
      </div>
      <Row
        title={t("默认画面质量", "Default image quality")}
        desc={t("弱网或跨国中继环境建议选择“均衡模式”或“流畅优先”，办公阅读代码建议“超清文字”。", "Use Balanced or Fast on high-latency links, or Sharp text for office reading.")}
        feature="video.quality"
      >
        <Segmented
          value={quality as "best" | "balanced" | "low"}
          onChange={setQuality}
          options={[
            { value: "best", label: t("超清文字", "Sharp") },
            { value: "balanced", label: t("均衡模式", "Balanced") },
            { value: "low", label: t("流畅优先", "Fast") },
          ]}
        />
      </Row>
      <Row
        title={t("帧率上限 (FPS / Hz)", "Frame rate ceiling (FPS)")}
        desc={t("局域网直连且显示器支持高刷时可选 90 / 120 FPS；日常办公推荐 60 FPS，弱网推荐 30 FPS。", "Pick 90 / 120 FPS on high-refresh LAN links; 60 FPS for daily work, 30 FPS for slow links.")}
      >
        <Segmented
          value={(["30", "60", "90", "120"].includes(fps) ? fps : "60") as "30" | "60" | "90" | "120"}
          onChange={setFps}
          options={[
            { value: "30", label: "30 Hz" },
            { value: "60", label: "60 Hz" },
            { value: "90", label: "90 Hz" },
            { value: "120", label: "120 Hz" },
          ]}
        />
      </Row>
      <Row
        title={t("真彩清晰文字模式 (YUV 4:4:4)", "True-color crisp text (YUV 4:4:4)")}
        desc={t("关闭色度压缩，显著改善远程中文字体、文档与代码边缘发虚问题（建议搭配全屏 1:1 显示；会略微增加带宽占用）。", "Disables 4:2:0 chroma subsampling for razor-sharp text edges (uses slightly more bandwidth).")}
      >
        <Toggle label={t("真彩清晰文字模式 (YUV 4:4:4)", "True-color crisp text (YUV 4:4:4)")} checked={i444 === "Y"} onChange={(on) => setI444(on ? "Y" : "")} />
      </Row>
      <Row
        title={t("视频编码偏好", "Video codec preference")}
        desc={t("“自动”会根据显卡能力智能协商；如需强制验证 NVIDIA NVENC 硬编，可选 H.264 或 H.265。", "Auto negotiates the best codec. Pick H.264 or H.265 to prefer GPU hardware encoding.")}
        feature="video.codec"
      >
        <Segmented
          value={(codec || "auto") as "auto" | "h264" | "h265" | "vp9" | "av1"}
          onChange={setCodec}
          options={[
            { value: "auto", label: t("自动", "Auto") },
            { value: "h264", label: "H.264" },
            { value: "h265", label: "H.265" },
            { value: "vp9", label: "VP9" },
            { value: "av1", label: "AV1" },
          ]}
        />
      </Row>
    </>
  );
}

function Appearance() {
  const { lang, setLang, t } = useLang();
  const [theme, setTheme] = useState<ThemePref>(getThemePref());
  return (
    <>
      <Row title={t("界面语言", "Language")} desc={t("默认使用简体中文，切换后立即生效。", "Defaults to Simplified Chinese; takes effect immediately.")}>
        <Segmented<Lang>
          value={lang}
          onChange={setLang}
          options={[
            { value: "zh-CN", label: "简体中文" },
            { value: "en", label: "English" },
          ]}
        />
      </Row>
      <HomeView />
      <Row title={t("主题外观", "Theme")}>
        <div className="flex gap-2">
          {(
            [
              ["system", t("跟随系统", "System"), Monitor],
              ["light", t("浅色", "Light"), Sun],
              ["dark", t("深色", "Dark"), Moon],
            ] as const
          ).map(([v, label, Icon]) => (
            <button
              key={v}
              onClick={() => {
                setTheme(v);
                setThemePref(v);
              }}
              className={`flex w-24 flex-col items-center gap-2 rounded-xl border p-3 text-caption transition ${theme === v ? "border-accent bg-accent/8 text-ink" : "border-hairline text-muted hover:text-ink"}`}
            >
              <Icon size={18} />
              {label}
            </button>
          ))}
        </div>
      </Row>
    </>
  );
}

function NetworkSection() {
  const { t } = useLang();
  const notify = useContext(Notify);
  const [server, setServer] = useOption("custom-rendezvous-server");
  const [relay, setRelay] = useOption("relay-server");
  const [key, setKey] = useOption("key");
  const [draft, setDraft] = useState<{ server: string; relay: string; key: string } | null>(null);
  const [presets, setPresets] = useState<ServerPreset[]>(loadServerPresets);
  const [newName, setNewName] = useState("");
  const [newServer, setNewServer] = useState("");
  const [newRelay, setNewRelay] = useState("");
  const [newKey, setNewKey] = useState("");
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const eff = usePolicy();
  const allowed = isOn(eff, "settings.server", false);
  const d = draft ?? { server, relay, key };

  const persistPresets = (next: ServerPreset[]) => {
    setPresets(next);
    saveServerPresets(next);
  };

  const pingOne = async (p: ServerPreset) => {
    setTesting((x) => ({ ...x, [p.id]: true }));
    try {
      const ms = await api.probeServerLatency(p.server);
      persistPresets(upsertServerPreset(presets, { ...p, latencyMs: ms }));
    } catch {
      persistPresets(upsertServerPreset(presets, { ...p, latencyMs: -1 }));
    } finally {
      setTesting((x) => ({ ...x, [p.id]: false }));
    }
  };

  const pingAll = async () => {
    const next = [...presets];
    for (let i = 0; i < next.length; i++) {
      const p = next[i];
      setTesting((x) => ({ ...x, [p.id]: true }));
      try {
        next[i] = { ...p, latencyMs: await api.probeServerLatency(p.server) };
      } catch {
        next[i] = { ...p, latencyMs: -1 };
      }
      setTesting((x) => ({ ...x, [p.id]: false }));
      persistPresets([...next]);
    }
  };

  const applyPreset = (p: ServerPreset) => {
    if (!allowed) {
      notify(t("当前策略禁止覆盖内置服务器地址", "Server override is disabled by policy"));
      return;
    }
    setServer(p.server);
    setRelay(p.relay);
    setKey(p.key);
    setDraft(null);
    notify(t(`已切换至线路：${p.name}`, `Switched server to ${p.name}`));
  };

  const field = (label: string, k: keyof typeof d, ph: string) => (
    <label className="block">
      <span className="text-caption text-muted">{label}</span>
      <input
        value={d[k]}
        disabled={!allowed}
        spellCheck={false}
        onChange={(e) => setDraft({ ...d, [k]: e.target.value })}
        placeholder={ph}
        className="mt-1 h-9 w-full rounded-xl border border-hairline bg-parchment px-3.5 font-mono text-caption outline-none focus-visible:border-focus"
      />
    </label>
  );
  return (
    <>
      <div className="rounded-2xl bg-parchment p-4 text-caption leading-relaxed text-muted">
        {t("RemotePilot 默认连接内置自有服务器。您可以在下方保存多组备用节点并一键测速切换。", "RemotePilot uses your built-in server by default. Save multiple server presets below to benchmark latency and switch.")}
        {!allowed && (
          <div>
            <Managed />
          </div>
        )}
      </div>

      {/* Multi-server presets with latency test */}
      <div className="mt-4 rounded-2xl border border-hairline bg-tile-2 p-4">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-callout font-medium text-ink">{t("多线路节点预设与测速", "Server presets & latency probe")}</div>
            <div className="text-footnote text-muted">{t("保存德国 / 新加坡 / 国内轻量云等多组节点，随时一键测延迟并切换。", "Save multiple relays, test TCP latency, and switch in one click.")}</div>
          </div>
          {presets.length > 0 && (
            <Button size="sm" variant="secondary" onClick={pingAll}>
              <RefreshCw size={13} />
              {t("一键测速", "Ping all")}
            </Button>
          )}
        </div>

        {presets.length > 0 && (
          <div className="mt-3 space-y-2">
            {presets.map((p) => {
              const active = server === p.server && relay === p.relay && key === p.key;
              const ms = p.latencyMs;
              const badge =
                testing[p.id]
                  ? t("测速中…", "Testing…")
                  : ms == null
                    ? t("未测速", "Untested")
                    : ms < 0
                      ? t("超时", "Timeout")
                      : `${ms} ms`;
              const tone = ms != null && ms > 0 ? (ms < 60 ? "text-ok" : ms < 160 ? "text-warn" : "text-danger") : "text-muted";
              return (
                <div key={p.id} className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 ${active ? "border-accent bg-accent/8" : "border-hairline bg-tile"}`}>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-caption font-semibold text-ink">{p.name}</span>
                      {active && <span className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-medium text-on-accent">{t("当前使用", "Active")}</span>}
                    </div>
                    <div className="truncate font-mono text-footnote text-muted">{p.server}</div>
                  </div>
                  <button type="button" onClick={() => pingOne(p)} className={`font-mono text-footnote font-medium hover:underline ${tone}`} title={t("点击重新测速", "Click to re-test")}>
                    {badge}
                  </button>
                  <Button size="sm" variant={active ? "secondary" : "primary"} disabled={!allowed || active} onClick={() => applyPreset(p)}>
                    {active ? t("已启用", "In use") : t("切换", "Use")}
                  </Button>
                  <button
                    type="button"
                    onClick={() => persistPresets(removeServerPreset(presets, p.id))}
                    title={t("删除节点", "Delete preset")}
                    className="grid h-7 w-7 place-items-center rounded-md text-muted hover:bg-danger/10 hover:text-danger"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <form
          className="mt-3 grid grid-cols-2 gap-2 border-t border-hairline pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!newServer.trim()) return;
            persistPresets(upsertServerPreset(presets, { name: newName || newServer, server: newServer, relay: newRelay, key: newKey }));
            setNewName("");
            setNewServer("");
            setNewRelay("");
            setNewKey("");
            notify(t("节点预设已添加", "Server preset added"));
          }}
        >
          <input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={t("线路名称（如 新加坡节点）", "Name (e.g. Singapore)")}
            className="h-8 rounded-lg border border-hairline bg-tile px-2.5 text-caption outline-none focus-visible:border-focus"
          />
          <input
            value={newServer}
            onChange={(e) => setNewServer(e.target.value)}
            placeholder={t("ID 服务器域名（必填）", "ID server host (required)")}
            className="h-8 rounded-lg border border-hairline bg-tile px-2.5 font-mono text-caption outline-none focus-visible:border-focus"
          />
          <input
            value={newRelay}
            onChange={(e) => setNewRelay(e.target.value)}
            placeholder={t("中继地址（留空同 ID）", "Relay host (optional)")}
            className="h-8 rounded-lg border border-hairline bg-tile px-2.5 font-mono text-caption outline-none focus-visible:border-focus"
          />
          <div className="flex gap-1.5">
            <input
              value={newKey}
              onChange={(e) => setNewKey(e.target.value)}
              placeholder={t("公钥（选填）", "Public key")}
              className="h-8 min-w-0 flex-1 rounded-lg border border-hairline bg-tile px-2.5 font-mono text-caption outline-none focus-visible:border-focus"
            />
            <Button type="submit" size="sm" variant="secondary" disabled={!newServer.trim()}>
              <Plus size={13} />
              {t("添加", "Add")}
            </Button>
          </div>
        </form>
      </div>

      <div className="mt-4 space-y-3">
        {field(t("ID 会合服务器", "ID server"), "server", t("内置默认", "built-in"))}
        {field(t("中继服务器", "Relay server"), "relay", t("同 ID 服务器", "same as ID server"))}
        {field(t("服务器公钥", "Public key"), "key", t("内置默认", "built-in"))}
      </div>
      <div className="mt-4 flex justify-end gap-2">
        {draft && (
          <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
            {t("放弃修改", "Discard")}
          </Button>
        )}
        <Button
          size="sm"
          variant="primary"
          disabled={!draft || !allowed}
          onClick={() => {
            setServer(d.server.trim());
            setRelay(d.relay.trim());
            setKey(d.key.trim());
            setDraft(null);
          }}
        >
          {t("应用", "Apply")}
        </Button>
      </div>
    </>
  );
}

function RecordingSection() {
  const { t } = useLang();
  const eff = usePolicy();
  const [st, setSt] = useState<RecordingsState | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = () => recordingsApi.list().then(setSt).catch((e) => setErr(errorText(e)));
  useEffect(() => {
    load();
  }, []);
  const act = (p: Promise<unknown>) => p.then(load).catch((e) => setErr(errorText(e)));
  const v = (k: string) => eff?.values[k] ?? "";
  const MODE: Record<string, string> = {
    off: t("已关闭。您的组织不允许录制会话。", "Off. Your organisation does not allow recording sessions."),
    "on-request": t("在会话工具栏点击录制按钮时按需录制。", "When you click the camera button in a session's toolbar."),
    always: t("每次会话开始时自动请求录制。", "Every session, from the start."),
  };
  return (
    <>
      <div className="rounded-2xl bg-parchment p-4 text-caption leading-relaxed text-muted">
        {t(
          "录屏文件以标准视频格式（WebM 或 MP4）保存在本地。录制前始终会征得对方同意并向对方显示录制状态。",
          "Recordings are standard video files (WebM or MP4) saved on this computer; any video player opens them. The other person is always asked first and sees that the session is recorded.",
        )}
      </div>
      <div className="border-b border-hairline py-4">
        <div className="flex items-center gap-6">
          <div className="min-w-0 flex-1">
            <div className="text-callout font-medium">{t("录屏保存目录", "Recording folder")}</div>
            <div data-testid="recording-folder" className="mt-1 break-all font-mono text-caption text-ink-80">
              {st?.folder ?? "…"}
            </div>
            {st?.locked ? <Managed /> : st?.custom && <div className="mt-0.5 text-footnote text-muted">{t("用户自定义路径", "Chosen by you")}</div>}
          </div>
          <div className="flex shrink-0 gap-2">
            {st && !st.locked && st.custom && (
              <Button size="sm" variant="ghost" onClick={() => act(recordingsApi.resetFolder())}>
                {t("恢复默认", "Use default")}
              </Button>
            )}
            {st && !st.locked && (
              <Button size="sm" onClick={() => act(recordingsApi.pickFolder())}>
                {t("更改…", "Change…")}
              </Button>
            )}
            <Button size="sm" onClick={() => act(recordingsApi.openFolder())}>
              {t("打开目录", "Open folder")}
            </Button>
          </div>
        </div>
        {err && <div className="mt-2 text-footnote text-danger">{err}</div>}
      </div>
      <Row title={t("录制模式", "Record")} desc={MODE[v("recording.mode")] ?? v("recording.mode")} feature="recording.mode">
        {null}
      </Row>
      <Row title={t("自动上传", "Upload")} desc={uploadText(v("recording.upload"), v("recording.upload-target"), v("recording.keep-local") !== "N")} feature="recording.upload">
        {null}
      </Row>
      <Row title={t("保留期限", "Keep recordings")} desc={retentionText(v("recording.max-days"))} feature="recording.max-days">
        {null}
      </Row>
      <p className="mt-3 text-footnote text-muted">
        {t("录屏模式、上传及保留周期由组织策略统一控制。", "Recording mode, upload and retention are set by your organisation's policy.")}
      </p>
    </>
  );
}

function About({ status }: { status: Status | null }) {
  const { lang, t } = useLang();
  const eff = usePolicy();
  const [up, setUp] = useState<UpdateStatus | string | null>(null);
  return (
    <div className="space-y-3 text-caption leading-relaxed text-muted">
      <div>
        <span className="font-semibold text-ink">RemotePilot</span> {status?.version ?? ""}
      </div>
      {eff && (
        <div>
          {t("策略状态：", "Policy ")}
          {eff.serial ? `serial ${eff.serial}` : t("默认", "defaults")}
          {eff.group ? `, group ${eff.group}` : ""} · {eff.sources.join(", ")}
        </div>
      )}
      <div className="flex items-center gap-3">
        <Button
          size="sm"
          onClick={() => {
            setUp(t("正在检查更新…", "Checking…"));
            updateApi.check().then(setUp).catch((e) => setUp(errorText(e)));
          }}
        >
          {t("检查更新", "Check for updates")}
        </Button>
        {up && <span className={typeof up !== "string" && up.stale ? "text-warn" : ""}>{typeof up === "string" ? up : updateLine(up, lang)}</span>}
      </div>
      <p>
        {t(
          "快速、私密的自主品牌远程桌面软件。基于开源项目 Tether 衍生开发，底层采用 RustDesk 开源核心。",
          "Fast, private remote desktop software. Derived from the open-source Tether project and built on the RustDesk open-source core.",
        )}
      </p>
      <p>
        {t(
          "本软件依据 GNU Affero 通用公共许可证第 3 版（AGPL-3.0）发布。完整对应源代码（含衍生修改）可从 RemotePilot 项目仓库获取：github.com/Berry-Blog/RemotePilot。",
          "Licensed under the GNU Affero General Public License v3 (AGPL-3.0). Complete corresponding source code, including modifications, is available from the RemotePilot repository (github.com/Berry-Blog/RemotePilot).",
        )}
      </p>
    </div>
  );
}

export function Settings({ onClose, status }: { onClose: () => void; status: Status | null }) {
  const { lang, t } = useLang();
  const [sec, setSec] = useState<Section>("security");
  const eff = usePolicy();
  const nav = NAV_ITEMS.filter((n) => n.id !== "diagnostics" || isOn(eff, "diagnostics.page"));
  const toast = useToast();
  const current = NAV_ITEMS.find((n) => n.id === sec)!;
  return (
    <Modal label={t("设置中心", "Settings")} onClose={onClose} width="min(860px,94vw)" className="flex h-[min(600px,92vh)] overflow-hidden rounded-2xl">
      <Notify.Provider value={toast.show}>
        <nav className="flex w-56 shrink-0 flex-col gap-0.5 border-r border-hairline bg-parchment p-3">
          <div className="px-3 pb-3 pt-2 text-callout font-semibold text-ink">{t("设置中心", "Settings")}</div>
          {nav.map(({ id, zh, en, icon: Icon }) => (
            <button
              key={id}
              onClick={() => setSec(id)}
              aria-current={sec === id || undefined}
              className={`flex h-9 items-center gap-2.5 rounded-lg px-3 text-left text-caption transition ${sec === id ? SELECTED : "text-muted hover:bg-tile-2 hover:text-ink"}`}
            >
              <Icon size={16} />
              {lang === "zh-CN" ? zh : en}
            </button>
          ))}
        </nav>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center justify-between px-7 pb-2 pt-5">
            <h2 className="text-title font-semibold text-ink">{lang === "zh-CN" ? current.zh : current.en}</h2>
            <IconButton label={t("关闭设置", "Close settings")} onClick={onClose}>
              <X size={18} />
            </IconButton>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-7 pb-7">
            {sec === "security" && <Security />}
            {sec === "access" && <Access status={status} />}
            {sec === "display" && <DisplaySection />}
            {sec === "recording" && <RecordingSection />}
            {sec === "appearance" && <Appearance />}
            {sec === "network" && <NetworkSection />}
            {sec === "diagnostics" && <Diagnostics />}
            {sec === "about" && <About status={status} />}
          </div>
        </div>
        {toast.node}
      </Notify.Provider>
    </Modal>
  );
}
