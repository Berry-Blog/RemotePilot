// The persistent policy bar (draft vs live) and the policy publish sheet.
import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useApp } from "../App";
import { api, host, invoke, midnight, type Device, type RelayResult } from "../lib/ipc";
import { liveCount, liveLine } from "../lib/live";
import { ChangeList, PublishSheet, RelayResults } from "./publish";
import { ProposeSheet, removeProposal } from "./proposals";
import { Badge, Button, IconButton, Modal, StatusDot } from "./ui";

export function PolicyBar() {
  const { live, liveError, changes, dirty, invalid, publish, go, reloadLive, can, draft } = useApp();
  const [synced, setSynced] = useState<RelayResult[] | null>(null);
  const [proposing, setProposing] = useState(false);
  const [busy, setBusy] = useState(false);
  const { on, of } = liveCount(live);
  const behind = live?.serial != null && on < of;
  const line = liveLine(live, liveError);

  const sync = async () => {
    setBusy(true);
    try {
      setSynced(await invoke<RelayResult[]>("policy_sync"));
    } catch (e: any) {
      setSynced([{ server: "", ok: false, error: e.message, detail: null }]);
    } finally {
      setBusy(false);
      reloadLive();
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-hairline bg-parchment/60 px-8 py-2.5 text-caption" role="status" aria-label="策略状态">
      <span className="flex items-center gap-2">
        <StatusDot tone={invalid ? "danger" : dirty ? "warn" : "ok"} />
        <span className="font-semibold">{invalid ? "草稿存在错误，无法发布" : dirty ? `草稿有 ${changes.length} 项未发布更改` : "草稿与线上策略一致"}</span>
      </span>
      <span className="h-4 w-px bg-hairline" aria-hidden />
      <span className="flex items-center gap-2">
        <StatusDot tone={line.tone} />
        <span title={liveError ?? undefined}>
          {line.text}
          {/* A later check failed: the value shown is from the check before. */}
          {live && liveError && <span className="text-danger">（上一次检查结果；重新检查失败：{liveError}）</span>}
        </span>
      </span>
      {live?.unconfigured.map((h) => (
        <button key={h} onClick={() => go("home")} title="策略将设备指向此中继，但当前管理台尚未向其发布。请在“状态与中继”中添加。">
          <Badge tone="warn">{h} 不在中继列表中</Badge>
        </button>
      ))}
      <span className="ml-auto" />
      {behind && can("sign") && (
        <Button size="sm" variant="secondary" disabled={busy} onClick={sync}>
          {busy ? "正在同步…" : `同步 ${of - on} 个落后中继`}
        </Button>
      )}
      <IconButton label="重新检查线上策略" onClick={reloadLive} className="h-8 w-8">
        <RefreshCw size={14} />
      </IconButton>
      <Button size="sm" variant="ghost" onClick={() => go("policy")}>
        审核草稿
      </Button>
      {can("sign") ? (
        <Button size="sm" variant="primary" disabled={!dirty || !!invalid} onClick={publish} title={invalid ?? undefined}>
          发布策略…
        </Button>
      ) : can("propose-policy") ? (
        <Button size="sm" variant="primary" disabled={!dirty || !!invalid} onClick={() => setProposing(true)} title={invalid ?? "提交给密钥持有人签名并发布"}>
          提交提案…
        </Button>
      ) : (
        <span className="text-muted" title="您的管理台角色为只读。策略编辑者可提交提案，密钥持有人可签名发布。">
          只读模式
        </span>
      )}
      {proposing && <ProposeSheet kind="policy" doc={draft} changes={changes.map((c) => c.text)} onClose={() => setProposing(false)} />}
      {synced && (
        <Modal
          onClose={() => setSynced(null)}
          title={<h2 className="text-headline font-semibold">中继已同步到最新</h2>}
          footer={
            <div className="flex justify-end">
              <Button variant="primary" onClick={() => setSynced(null)}>
                完成
              </Button>
            </div>
          }
        >
          <RelayResults results={synced.filter((r) => r.server)} />
          {synced.some((r) => !r.server) && <p className="text-caption text-danger">{synced.find((r) => !r.server)?.error}</p>}
        </Modal>
      )}
    </div>
  );
}

export function PolicyPublish({ onClose }: { onClose: () => void }) {
  const { draft, setDraft, changes, live, state, reloadLive, go, reviewing, setReviewing } = useApp();
  const [serial, setSerial] = useState<number | null>(null);
  const missing = live?.unconfigured ?? [];
  const mustTick = changes.some((c) => c.confirm);
  const [ticked, setTicked] = useState(false);

  const run = async (skip: string[]) => {
    const r = await api.publish(draft, skip);
    setSerial(r.serial);
    // A reviewed proposal is published now: it leaves the relays' list.
    if (reviewing?.kind === "policy" && r.relays.some((x) => x.ok)) {
      removeProposal(reviewing).catch(() => {});
      setReviewing(null);
    }
    setDraft({ ...draft, serial: r.serial, issued_at: Math.floor(Date.now() / 1000) });
    reloadLive();
    return r.relays;
  };

  return (
    <PublishSheet
      title="发布策略"
      action="立即发布"
      blocked={mustTick && !ticked}
      run={run}
      onClose={onClose}
      after={() => serial != null && <Adoption serial={serial} />}
      warning={
        missing.length > 0 && (
          <div className="rounded-xl border border-warn/60 p-3 text-caption">
            <p className="font-semibold text-warn">
              {missing.join(", ")} 在当前策略中被引用，但尚未加入管理台的中继列表。
            </p>
            <p className="mt-1 text-muted">
              本次仅发布到 {state.servers.map(host).join(", ")}。使用其他中继的设备将继续保持旧策略，请先添加对应中继。
            </p>
            <Button
              size="sm"
              className="mt-2"
              onClick={() => {
                onClose();
                go("home");
              }}
            >
              前往“状态与中继”
            </Button>
          </div>
        )
      }
    >
      <p className="mb-2 text-caption text-muted">
        与线上策略{live?.serial != null ? `（序号 ${live.serial}）` : ""}相比共有 {changes.length} 项更改：
      </p>
      <ChangeList changes={changes} />
      {mustTick && (
        <label className="mt-3 flex items-start gap-2 text-caption font-semibold text-warn">
          <input type="checkbox" className="mt-0.5" checked={ticked} onChange={(e) => setTicked(e.target.checked)} />
          我已核对上述中继服务器地址，确认此策略下的设备均通过它们连接。
        </label>
      )}
    </PublishSheet>
  );
}

/** How many recently active devices already report the new serial; refreshes every 30 s for 10 min. */
function Adoption({ serial }: { serial: number }) {
  const { live } = useApp();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [at, setAt] = useState<Date | null>(null);
  useEffect(() => {
    const start = Date.now();
    const load = () =>
      api.devices().then(
        (r) => {
          setDevices(r.devices);
          setAt(new Date());
        },
        () => {},
      );
    load();
    const t = window.setInterval(() => (Date.now() - start > 10 * 60_000 ? clearInterval(t) : load()), 30_000);
    return () => clearInterval(t);
  }, [serial]);

  const eff = Object.fromEntries((live?.effective.technician ?? []).map((r) => [r.id, r.value]));
  const minutes = eff["policy.refresh-minutes"] || "15";
  const fast = eff["policy.fast-apply"] === "Y";
  const since = Math.min(midnight(), Math.floor(Date.now() / 1000) - 86400);
  const recent = (devices ?? []).filter((d) => d.last_seen >= since);
  const done = recent.filter((d) => d.serial >= serial).length;

  return (
    <div className="mt-5 rounded-2xl bg-parchment p-4">
      <p className="text-callout font-semibold">
        {devices ? `${done} of ${recent.length} devices active in the last 24 h run serial ${serial}` : "Reading devices…"}
      </p>
      {devices && recent.length > 0 && (
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-hairline" aria-hidden>
          <div className="h-full origin-left rounded-full bg-accent transition-transform" style={{ transform: `scaleX(${done / recent.length})` }} />
        </div>
      )}
      <p className="mt-3 text-caption text-muted">
        {fast
          ? "Fast apply is on: devices pick the policy up within about a minute."
          : `Devices pick it up within ${minutes} minutes (policy.refresh-minutes). For a rollout you watch live, turn on Fast apply (policy.fast-apply, checks every minute), publish, and turn it off again afterwards.`}{" "}
        On one device, <code className="font-mono">tether --policy-refresh</code> applies it at once.
      </p>
      <p className="mt-2 text-footnote text-muted">Updates every 30 s for 10 minutes{at ? ` · last ${at.toLocaleTimeString()}` : ""}</p>
    </div>
  );
}
