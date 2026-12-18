import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useApp } from "../App";
import { ago, api, midnight, type Device } from "../lib/ipc";
import { paginate } from "../lib/paging";
import { compareVersion } from "../lib/releases";
import { Badge, ErrorText, IconButton, PageHeader, Pager, Segmented, Select, Sub, Table, TextField } from "../components/ui";

/** "windows 10.0.26300" → "windows"; "macos 15.1" / "darwin 24.1" → "macos". */
const family = (os: string) => {
  const f = os.trim().split(/\s+/)[0]?.toLowerCase() ?? "";
  return f === "darwin" || f === "mac" ? "macos" : f || "unknown";
};
const FAMILY: Record<string, string> = { windows: "Windows", macos: "macOS", linux: "Linux" };
const familyName = (f: string) => FAMILY[f] ?? f;

/** Newest version first. */
const byVersion = (a: string, b: string) => compareVersion(b, a);

export function Devices() {
  const { draft, setDraft, live } = useApp();
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const [q, setQ] = useState("");
  const [when, setWhen] = useState<"all" | "today">("all");
  const [os, setOs] = useState("");
  const [version, setVersion] = useState("");
  const [profile, setProfile] = useState("");
  const [group, setGroup] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [page, setPage] = useState(0);

  const load = () => {
    setError(null);
    api.devices().then(
      (r) => {
        setDevices(r.devices);
        setFailed(r.failed);
      },
      (e) => setError(e.message),
    );
  };
  useEffect(load, []);

  const all = devices ?? [];
  const today = midnight();
  const activeToday = all.filter((d) => d.last_seen >= today).length;
  const families = [...new Set(all.map((d) => family(d.os)))].sort();
  const versions = [...new Set(all.map((d) => d.version))].sort(byVersion);
  const text = q.trim().toLowerCase();
  const rows = all
    .filter((d) => when === "all" || d.last_seen >= today)
    .filter((d) => !os || family(d.os) === os)
    .filter((d) => !version || d.version === version)
    .filter((d) => !profile || d.profile === profile)
    .filter((d) => !group || (group === "-" ? !draft.assignments[d.uuid] : draft.assignments[d.uuid] === group))
    .filter((d) => !text || [d.id, d.uuid, d.profile, d.version, d.os, d.ip, draft.assignments[d.uuid] ?? ""].some((v) => String(v).toLowerCase().includes(text)))
    .sort((a, b) => b.last_seen - a.last_seen);
  const filtered = when !== "all" || os || version || profile || group || text;
  // Back to page 1 whenever the filters change; paginate() clamps if the list shrinks otherwise.
  useEffect(() => setPage(0), [when, os, version, profile, group, text]);
  const pg = paginate(rows, page);

  const assign = (uuid: string, g: string) => {
    const assignments = { ...draft.assignments };
    if (g) assignments[uuid] = g;
    else delete assignments[uuid];
    setDraft({ ...draft, assignments });
  };

  const liveSerial = live?.serial ?? null;

  return (
    <>
      <PageHeader title="设备管理" sub="过去 180 天内向任意中继签到的所有 RemotePilot 设备。分组调整会保存在策略草稿中，请在顶部策略栏点击发布。">
        <IconButton label="刷新" onClick={load}>
          <RefreshCw size={16} />
        </IconButton>
      </PageHeader>

      <div className="mb-3 flex flex-wrap items-center gap-2">
        <TextField className="max-w-56 rounded-full" placeholder="搜索设备 ID、UUID、IP…" aria-label="搜索设备" value={q} onChange={(e) => setQ(e.target.value)} />
        <Segmented<"all" | "today">
          label="活跃时间"
          value={when}
          onChange={setWhen}
          options={[
            { value: "all", label: "全部", count: all.length },
            { value: "today", label: "今日活跃", count: activeToday },
          ]}
        />
        <Select className={`max-w-40 ${os ? "border-accent! font-semibold" : ""}`} aria-label="操作系统" value={os} onChange={(e) => setOs(e.target.value)}>
          <option value="">全部系统</option>
          {families.map((f) => (
            <option key={f} value={f}>
              {familyName(f)} ({all.filter((d) => family(d.os) === f).length})
            </option>
          ))}
        </Select>
        <Select className={`max-w-40 ${version ? "border-accent! font-semibold" : ""}`} aria-label="客户端版本" value={version} onChange={(e) => setVersion(e.target.value)}>
          <option value="">全部版本</option>
          {versions.map((v) => (
            <option key={v} value={v}>
              {v} ({all.filter((d) => d.version === v).length})
            </option>
          ))}
        </Select>
        <Select className={`max-w-40 ${profile ? "border-accent! font-semibold" : ""}`} aria-label="角色配置" value={profile} onChange={(e) => setProfile(e.target.value)}>
          <option value="">全部类型</option>
          <option value="technician">主控端 (Technician)</option>
          <option value="customer">受控端 (Customer)</option>
        </Select>
        <Select className={`max-w-40 ${group ? "border-accent! font-semibold" : ""}`} aria-label="设备分组" value={group} onChange={(e) => setGroup(e.target.value)}>
          <option value="">全部分组</option>
          <option value="-">未分组</option>
          {Object.keys(draft.groups).map((g) => (
            <option key={g}>{g}</option>
          ))}
        </Select>
      </div>
      <p className="mb-4 text-caption text-muted">
        {devices ? (
          <>
            显示 <span className="font-semibold text-ink">{rows.length}</span> / {all.length} 台设备 · 今日活跃 {activeToday} 台
            {liveSerial != null && ` · ${all.filter((d) => d.serial < liveSerial).length} 台尚未更新至最新线上策略（序号 ${liveSerial}）`}
            {filtered && (
              <button
                className="ml-2 text-accent"
                onClick={() => {
                  setQ("");
                  setWhen("all");
                  setOs("");
                  setVersion("");
                  setProfile("");
                  setGroup("");
                }}
              >
                清除筛选
              </button>
            )}
          </>
        ) : (
          "正在从各中继读取设备列表…"
        )}
      </p>
      <div className="mb-4 flex flex-col gap-1">
        <ErrorText error={error} />
        {failed.map((f) => (
          <ErrorText key={f} error={`部分中继设备读取失败：${f}`} />
        ))}
      </div>
      <Table head={["设备", "客户端", "策略版本", "最近活跃", "分组"]} empty={devices && !rows.length ? (filtered ? "没有符合筛选条件的设备。" : "暂无设备签到。") : false}>
        {pg.items.map((d) => {
          const groups = Object.entries(draft.groups).filter(([, g]) => g.profile === d.profile);
          const stale = liveSerial != null && d.serial < liveSerial;
          return (
            <tr key={d.uuid}>
              <td>
                <p className="whitespace-nowrap font-mono">{d.id || "–"}</p>
                <p className="select-text break-all font-mono text-footnote text-muted">{d.uuid}</p>
              </td>
              <td>
                <p className="capitalize">{d.profile}</p>
                <Sub>
                  {d.version} · {d.os}
                </Sub>
              </td>
              <td>
                <span className="flex items-center gap-1.5">
                  {d.serial}
                  {liveSerial != null &&
                    (stale ? (
                      <Badge tone="warn" title={`线上策略序号为 ${liveSerial}，设备将在下次轮询时自动拉取更新。`}>
                        待同步
                      </Badge>
                    ) : (
                      <Badge tone="ok">最新</Badge>
                    ))}
                </span>
              </td>
              <td>
                <p className="whitespace-nowrap" title={new Date(d.last_seen * 1000).toLocaleString()}>
                  {ago(d.last_seen)}
                </p>
                <Sub mono>{d.ip}</Sub>
              </td>
              <td>
                <Select className="min-w-36" aria-label={`设备 ${d.id || d.uuid} 的分组`} value={draft.assignments[d.uuid] ?? ""} onChange={(e) => assign(d.uuid, e.target.value)}>
                  <option value="">未分组</option>
                  {groups.map(([name]) => (
                    <option key={name}>{name}</option>
                  ))}
                </Select>
              </td>
            </tr>
          );
        })}
      </Table>
      <Pager {...pg} onPage={setPage} noun="devices" />
    </>
  );
}
