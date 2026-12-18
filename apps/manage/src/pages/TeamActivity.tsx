import { useEffect, useState } from "react";
import { ask, save } from "@tauri-apps/plugin-dialog";
import { Download, RefreshCw } from "lucide-react";
import { useApp } from "../App";
import { host, inTauri, invoke, when } from "../lib/ipc";
import { activityCsv, detailText, refused, targetText, who, type ActivityRecord, type RelayState } from "../lib/activity";
import { Badge, Button, ErrorText, IconButton, Label, PageHeader, Select, Table, TextField } from "../components/ui";

const SPANS = [
  { value: "1", label: "最近 24 小时" },
  { value: "7", label: "最近 7 天" },
  { value: "30", label: "最近 30 天" },
  { value: "90", label: "最近 90 天" },
];

/** What staff did on the relays (design 12.5): every relay's team audit log, newest first. */
export function TeamActivity() {
  const { toast } = useApp();
  const [span, setSpan] = useState("7");
  const [actor, setActor] = useState("");
  const [device, setDevice] = useState("");
  const [customer, setCustomer] = useState("");
  const [event, setEvent] = useState("");
  const [data, setData] = useState<{ records: ActivityRecord[]; relays: RelayState[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  /** `deep`: the chain check reads further back on every relay ("Read further back"). */
  const load = async (deep = false) => {
    setBusy(true);
    setError(null);
    try {
      const since = Math.floor(Date.now() / 1000) - Number(span) * 86400;
      setData(await invoke("team_activity", { filter: { since, actor, device, customer, event, limit: 2000 }, deep }));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => void load(), [span]);

  const accept = async (server: string, chain?: string) => {
    const risk =
      chain === "undecided"
        ? "This PC could not check that the log still continues from the point it last read. Accepting takes whatever the relay holds now as the new starting point: if its log was rewritten, that is accepted for good. Read further back first, or compare with a copy kept elsewhere (the relay's journal)."
        : "The relay's log no longer continues from the point this PC last read: records were removed or rewritten. Accepting takes the rewritten log as the new starting point. Compare with a copy kept elsewhere (the relay's journal) first.";
    if (inTauri && !(await ask(risk, { title: `Accept the state of ${host(server)}`, kind: "warning", okLabel: "Accept the risk" }))) return;
    try {
      await invoke("team_activity_accept", { server });
      await load();
    } catch (e: any) {
      toast(e.message);
    }
  };

  const exportCsv = async () => {
    if (!data) return;
    const path = inTauri ? await save({ defaultPath: "tether-team-activity.csv", filters: [{ name: "CSV", extensions: ["csv"] }] }) : null;
    if (inTauri && !path) return;
    await invoke("text_save", { path, text: activityCsv(data.records) });
    // The export is recorded on the relays (Manage's own record).
    invoke("audit_export", { what: "team-activity", rows: data.records.length }).catch(() => {});
    toast(`Exported ${data.records.length} records.`);
  };

  // The relay's chain warning (the first) carries the buttons.
  const warnings = data?.relays.flatMap((r) => r.warnings.map((w, i) => ({ server: r.server, w, chain: i === 0 && (r.chain === "broken" || r.chain === "undecided") ? r.chain : undefined }))) ?? [];

  return (
    <>
      <PageHeader title="团队活动" sub="团队成员在各中继服务器上的操作审计记录：登录、打开主机、搜索、策略变更与管理台操作。">
        <IconButton label="刷新" onClick={() => load()}>
          <RefreshCw size={16} />
        </IconButton>
        <Button onClick={exportCsv} disabled={!data?.records.length}>
          <Download size={16} /> 导出 CSV…
        </Button>
      </PageHeader>
      <form
        className="mb-4 grid grid-cols-5 items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          load();
        }}
      >
        <Label text="时间范围">
          <Select value={span} onChange={(e) => setSpan(e.target.value)}>
            {SPANS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </Select>
        </Label>
        <Label text="操作人" hint="姓名、用户名、OID 或密钥 ID">
          <TextField value={actor} onChange={(e) => setActor(e.target.value)} />
        </Label>
        <Label text="设备" hint="设备 ID 或 UUID">
          <TextField value={device} onChange={(e) => setDevice(e.target.value)} />
        </Label>
        <Label text="客户">
          <TextField value={customer} onChange={(e) => setCustomer(e.target.value)} />
        </Label>
        <Label text="事件类型" hint="如 sign-in, report, search, policy-publish">
          <TextField value={event} onChange={(e) => setEvent(e.target.value)} />
        </Label>
        <button type="submit" hidden />
      </form>
      <ErrorText error={error} />
      {warnings.map(({ server, w, chain }, i) => (
        <div key={i} role="alert" className="mb-2 flex items-center gap-3 rounded-lg border border-danger/50 p-3 text-caption text-danger">
          <span className="select-text">{w}</span>
          {chain === "undecided" && (
            <Button size="sm" className="ml-auto" disabled={busy} onClick={() => load(true)}>
              Read further back
            </Button>
          )}
          {chain && (
            <Button size="sm" className={chain === "undecided" ? "" : "ml-auto"} onClick={() => accept(server, chain)}>
              Accept the relay's state…
            </Button>
          )}
        </div>
      ))}
      {data?.relays
        .filter((r) => !r.ok)
        .map((r) => (
          <p key={r.server} className="select-text text-caption text-danger">
            {host(r.server)}: {r.error}
          </p>
        ))}
      {data?.relays.some((r) => r.more) && <p className="mb-2 text-caption text-muted">More records than shown: narrow the period or the filters.</p>}
      {busy && !data && <p className="text-caption text-muted">正在读取…</p>}
      {data && (
        <Table head={["时间", "中继", "操作人", "事件", "设备", "详情", "结果"]} empty={!data.records.length && "当前筛选条件下无记录。"}>
          {data.records.map((r, i) => (
            <tr key={i}>
              <td className="whitespace-nowrap">{when(r.ts)}</td>
              <td>{host(r.relay)}</td>
              <td className="select-text">{who(r)}</td>
              <td>
                {r.event}
                {r.self_reported && (
                  <Badge tone="muted" title="Reported by the person's app, not seen by the relay">
                    self-reported
                  </Badge>
                )}
              </td>
              <td className="select-text">{targetText(r)}</td>
              <td className="max-w-[260px] truncate select-text text-footnote" title={detailText(r)}>
                {detailText(r)}
              </td>
              <td className={refused(r) ? "text-danger" : ""}>{r.result ?? ""}</td>
            </tr>
          ))}
        </Table>
      )}
    </>
  );
}
