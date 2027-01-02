import { ReactNode, useEffect, useState } from "react";
import { Stats, StatTotals, getStats } from "../api";
import { Avatar } from "../ui";

type Range = 7 | 30 | 90;
type Scope = "all" | "me";

const RANGE_KEY = "tts.analyticsRange";
const SCOPE_KEY = "tts.analyticsScope";

/** A toolbar choice that is remembered in this browser. */
function useRemembered<T extends string | number>(key: string, options: readonly T[], fallback: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try { const saved = localStorage.getItem(key); return options.find((o) => String(o) === saved) ?? fallback; } catch { return fallback; }
  });
  function choose(next: T) {
    setValue(next);
    try { localStorage.setItem(key, String(next)); } catch { /* storage is blocked: the choice lasts until the page is left */ }
  }
  return [value, choose];
}

const n0 = (n: number) => Math.round(n).toLocaleString("en-US");
const pct = (part: number, whole: number) => (whole ? Math.round((part / whole) * 1000) / 10 : 0);
const successRate = (t: Pick<StatTotals, "done" | "failed">) => pct(t.done, t.done + t.failed);
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;
const shortDate = (iso: string, opts: Intl.DateTimeFormatOptions) => new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...opts });
function ago(iso: string, now: string) {
  const h = (Date.parse(now) - Date.parse(iso)) / 36e5;
  return h < 1 ? "just now" : h < 24 ? `${Math.round(h)}h ago` : `${Math.round(h / 24)}d ago`;
}
function duration(seconds: number): ReactNode {
  return seconds >= 3600 ? <>{(seconds / 3600).toFixed(1)}<small>h</small></> : <>{Math.round(seconds / 60)}<small>min</small></>;
}

function Spark({ values, color = "var(--accent)" }: { values: number[]; color?: string }) {
  const w = 84, h = 28, max = Math.max(...values, 1), step = values.length > 1 ? w / (values.length - 1) : 0;
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(h - 3 - (v / max) * (h - 6)).toFixed(1)}`).join(" ");
  return <svg className="an-spark" viewBox={`0 0 ${w} ${h}`} aria-hidden="true"><polyline points={pts} fill="none" stroke={color} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" /></svg>;
}

function Delta({ cur, prev, days, points }: { cur: number; prev: number; days: number; points?: boolean }) {
  if (!prev) return <span className="an-delta flat">No earlier data</span>;
  const diff = points ? cur - prev : ((cur - prev) / prev) * 100, flat = Math.abs(diff) < 0.5;
  return (
    <span className={`an-delta ${flat ? "flat" : diff > 0 ? "up" : "down"}`}>
      {diff >= 0 ? "▲" : "▼"} {Math.abs(diff).toFixed(points ? 1 : 0)}{points ? " pp" : "%"} <span>vs prev {days}d</span>
    </span>
  );
}

function Kpi({ label, value, delta, spark }: { label: string; value: ReactNode; delta: ReactNode; spark: ReactNode }) {
  return <section className="an-card an-kpi an-s3"><span className="eyebrow">{label}</span><div className="v">{value}</div><div className="foot">{delta}{spark}</div></section>;
}

function DailyChart({ daily, days }: { daily: Stats["daily"]; days: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 760, H = 250, L = 34, B = 24, T = 8, bw = (W - L) / daily.length;
  const max = Math.max(Math.ceil(Math.max(...daily.map((d) => d.jobs), 1) / 8) * 8, 8);
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const step = days <= 7 ? 1 : days <= 30 ? 5 : 14;
  const d = hover === null ? null : daily[hover];
  return (
    <div className="an-chart" onMouseLeave={() => setHover(null)} tabIndex={0} role="group" aria-label="Daily chart. Use the left and right arrow keys to read each day."
      onFocus={() => setHover((h) => h ?? daily.length - 1)} onBlur={() => setHover(null)}
      onKeyDown={(e) => {
        const at = hover ?? daily.length - 1, last = daily.length - 1;
        const to = e.key === "ArrowLeft" ? at - 1 : e.key === "ArrowRight" ? at + 1 : e.key === "Home" ? 0 : e.key === "End" ? last : null;
        if (to !== null) { e.preventDefault(); setHover(Math.min(last, Math.max(0, to))); }
      }}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Generations per day, by final state">
        {[0, 1, 2, 3, 4].map((i) => <g key={i}><line className="gl" x1={L} x2={W} y1={y((max / 4) * i)} y2={y((max / 4) * i)} /><text x={L - 8} y={y((max / 4) * i) + 4} textAnchor="end">{Math.round((max / 4) * i)}</text></g>)}
        {daily.map((day, i) => {
          const x = L + i * bw + bw * 0.14, w = bw * 0.72;
          let acc = 0;
          return (
            <g key={day.date}>
              {([["done", "var(--accent)"], ["failed", "var(--bad)"], ["cancelled", "#5C5F6B"]] as const).map(([k, color]) => {
                const v = day[k]; if (!v) return null;
                const top = y(acc + v), h = y(acc) - top; acc += v;
                return <rect key={k} x={x} y={top} width={w} height={Math.max(h, 1)} rx={w > 6 ? 2 : 1} fill={color} />;
              })}
              <rect x={L + i * bw} y={T} width={bw} height={H - T - B} fill="transparent" onMouseEnter={() => setHover(i)} />
              {(daily.length - 1 - i) % step === 0 && <text x={L + i * bw + bw / 2} y={H - 6} textAnchor="middle">{shortDate(day.date, { month: "short", day: "numeric" })}</text>}
            </g>
          );
        })}
      </svg>
      {d && hover !== null && (
        <div className="an-tip" role="status" style={{ left: `${((L + hover * bw + bw / 2) / W) * 100}%`, top: `${(y(d.jobs) / H) * 100}%` }}>
          <b>{shortDate(d.date, { weekday: "short", month: "short", day: "numeric" })}</b>
          <span>Done <em>{d.done}</em></span><span>Failed <em>{d.failed}</em></span><span>Cancelled <em>{d.cancelled}</em></span>
        </div>
      )}
    </div>
  );
}

function Bars({ rows, max, label }: { rows: { name: string; count: number; clone?: boolean }[]; max: number; label: (n: number) => string }) {
  return (
    <div className="an-rows">
      {rows.map((r) => (
        <div className="an-brow" key={r.name + (r.clone ? "c" : "")}>
          <span className="nm"><span>{r.name}</span>{r.clone && <span className="an-tag">clone</span>}</span>
          <span className="track"><i className={r.clone ? "clone" : ""} style={{ width: `${Math.max((r.count / max) * 100, 2)}%` }} /></span>
          <span className="n mono">{label(r.count)}</span>
        </div>
      ))}
    </div>
  );
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
function Heatmap({ grid }: { grid: number[][] }) {
  const max = Math.max(...grid.flat(), 1);
  const [sel, setSel] = useState<[number, number] | null>(null);   // the cell being read with the keyboard: [day, hour]
  const tell = (d: number, h: number) => `${WEEKDAYS[d]} ${String(h).padStart(2, "0")}:00 · ${grid[d][h]} jobs`;
  function onKeyDown(e: React.KeyboardEvent) {
    const [d, h] = sel ?? [0, 0];
    const move: Record<string, [number, number]> = { ArrowUp: [d - 1, h], ArrowDown: [d + 1, h], ArrowLeft: [d, h - 1], ArrowRight: [d, h + 1], Home: [d, 0], End: [d, 23] };
    const to = move[e.key];
    if (!to) return;
    e.preventDefault();
    setSel([Math.min(grid.length - 1, Math.max(0, to[0])), Math.min(23, Math.max(0, to[1]))]);
  }
  return (
    <>
      <div className="an-heat" tabIndex={0} role="group" aria-label="Jobs by weekday and hour, UTC. Use the arrow keys to read each hour."
        onFocus={() => setSel((s) => s ?? [0, 0])} onBlur={() => setSel(null)} onKeyDown={onKeyDown}>
        <span />{Array.from({ length: 24 }, (_, h) => <span className="hh" key={h}>{h % 3 === 0 ? String(h).padStart(2, "0") : ""}</span>)}
        {grid.map((row, d) => [
          <span className="hl" key={`l${d}`}>{WEEKDAYS[d]}</span>,
          ...row.map((v, h) => <span className={`c${sel?.[0] === d && sel[1] === h ? " sel" : ""}`} key={`${d}-${h}`} title={tell(d, h)}
            style={{ "--a": v ? 0.08 + (v / max) * 0.87 : 0.03 } as React.CSSProperties} />),
        ])}
      </div>
      <p className="sub an-read" role="status">{sel ? tell(sel[0], sel[1]) : ""}</p>
    </>
  );
}

function WaitChart({ wait }: { wait: Stats["wait"] }) {
  const W = 420, H = 150, bw = W / wait.buckets.length, max = Math.max(...wait.buckets, 1);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label="Queue wait distribution">
      {wait.buckets.map((c, i) => {
        const h = (c / max) * (H - 38), late = i >= 5;
        return (
          <g key={wait.labels[i]}>
            <rect x={i * bw + 6} y={H - 22 - h} width={bw - 12} height={h} rx="4" fill={late ? "var(--bad)" : "var(--accent)"} opacity={late ? 0.85 : 1} />
            <text x={i * bw + bw / 2} y={H - 22 - h - 6} textAnchor="middle" style={{ fill: "var(--soft)" }}>{c}</text>
            <text x={i * bw + bw / 2} y={H - 6} textAnchor="middle">{wait.labels[i]}</text>
          </g>
        );
      })}
    </svg>
  );
}

function Seg<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return <div className="seg" role="group" aria-label={label}>{options.map(([v, text]) => <button key={String(v)} aria-pressed={v === value} onClick={() => onChange(v)}>{text}</button>)}</div>;
}

export default function Analytics({ isAdmin }: { isAdmin: boolean }) {
  const [days, setDays] = useRemembered<Range>(RANGE_KEY, [7, 30, 90], 30);
  const [scope, setScope] = useRemembered<Scope>(SCOPE_KEY, ["all", "me"], "all");
  const [s, setStats] = useState<Stats | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let stale = false;
    setLoading(true);
    getStats(days, scope)
      .then((s) => { if (!stale) { setStats(s); setError(""); } })
      .catch((e) => { if (!stale) setError((e as Error).message); })
      .finally(() => { if (!stale) setLoading(false); });
    return () => { stale = true; };
  }, [days, scope]);

  const header = (
    <header className="pagehead"><div><h1>Analytics</h1><p className="muted">How the studio is being used, from stored jobs, voices and GPU workers</p></div>
      <div className="an-tools">
        <Seg label="Scope" value={scope} onChange={setScope} options={[["all", "Everyone"], ["me", "Just me"]]} />
        <Seg label="Range" value={days} onChange={setDays} options={[[7, "7 days"], [30, "30 days"], [90, "90 days"]]} />
      </div></header>
  );
  if (!s) return <div className="an">{header}{error ? <p className="error" role="alert">{error}</p> : <p className="muted" role="status">Loading…</p>}</div>;

  const { totals: t, previous: p } = s;
  const rate = successRate(t), prevRate = successRate(p);
  const series = (f: (d: Stats["daily"][number]) => number) => s.daily.map(f);
  const clones = s.kinds.clone, presets = s.kinds.preset, talks = s.kinds.conversation ?? 0, songs = s.kinds.music ?? 0, all = Math.max(t.jobs, 1);
  const langMax = Math.max(...s.languages.map((l) => l.count), 1), voiceMax = Math.max(...s.voices.map((v) => v.count), 1);
  const w = s.wait;

  return (
    <div className="an" aria-busy={loading}>
      {header}
      {error && <p className="error" role="alert">{error}</p>}
      {t.jobs === 0 && <p className="empty">No generations in this period.</p>}
      <div className="an-grid">
        <Kpi label="Generations" value={n0(t.jobs)} delta={<Delta cur={t.jobs} prev={p.jobs} days={days} />} spark={<Spark values={series((d) => d.jobs)} />} />
        <Kpi label="Audio generated" value={duration(t.audio_seconds)} delta={<Delta cur={t.audio_seconds} prev={p.audio_seconds} days={days} />} spark={<Spark values={series((d) => d.audio_seconds)} />} />
        <Kpi label="Success rate" value={<>{rate}<small>%</small></>} delta={<Delta cur={rate} prev={prevRate} days={days} points />}
          spark={<Spark color="var(--good)" values={series((d) => (d.done + d.failed ? d.done / (d.done + d.failed) : 0))} />} />
        <Kpi label="Characters synthesised" value={t.chars > 1e5 ? <>{Math.round(t.chars / 1e3)}<small>k</small></> : n0(t.chars)} delta={<Delta cur={t.chars} prev={p.chars} days={days} />} spark={<Spark values={series((d) => d.chars)} />} />

        <section className="an-card an-s8">
          <div className="an-head"><div><h2>Generations per day</h2><p className="sub">Jobs by final state (UTC days)</p></div>
            <div className="an-legend"><span><i style={{ background: "var(--accent)" }} />Done</span><span><i style={{ background: "var(--bad)" }} />Failed</span><span><i style={{ background: "#5C5F6B" }} />Cancelled</span></div></div>
          <DailyChart daily={s.daily} days={days} />
        </section>
        <section className="an-card an-s4">
          <div><h2>Preset vs cloned voices</h2><p className="sub">Share of generations</p></div>
          <div className="an-split" aria-hidden="true"><i style={{ width: `${(presets / all) * 100}%`, background: "var(--accent)" }} /><i style={{ width: `${(clones / all) * 100}%`, background: "#8FB4FF" }} /><i style={{ width: `${(talks / all) * 100}%`, background: "#E3A6FF" }} /><i style={{ width: `${(songs / all) * 100}%`, background: "#7FD8A8" }} /></div>
          <div className="an-nums"><div><b>{pct(presets, all)}%</b><span>Preset · {n0(presets)}</span></div><div><b style={{ color: "#8FB4FF" }}>{pct(clones, all)}%</b><span>Cloned · {n0(clones)}</span></div>{talks > 0 && <div><b style={{ color: "#E3A6FF" }}>{pct(talks, all)}%</b><span>Conversations · {n0(talks)}</span></div>}{songs > 0 && <div><b style={{ color: "#7FD8A8" }}>{pct(songs, all)}%</b><span>Songs · {n0(songs)}</span></div>}</div>
          <div><h2 style={{ marginBottom: 12 }}>Languages</h2><Bars rows={s.languages} max={langMax} label={(c) => `${pct(c, all)}%`} /></div>
        </section>

        <section className="an-card an-s5">
          <div className="an-head"><div><h2>Top voices</h2><p className="sub">By number of generations</p></div></div>
          <Bars rows={s.voices.map((v) => ({ name: v.name, count: v.count, clone: v.kind === "clone" }))} max={voiceMax} label={n0} />
        </section>
        <section className="an-card an-s7">
          <div className="an-head"><div><h2>When people generate</h2><p className="sub">Jobs by weekday and hour (UTC)</p></div><div className="an-scale">fewer<i />more</div></div>
          <Heatmap grid={s.heatmap} />
        </section>

        <section className="an-card an-s7">
          <div><h2>GPU workers</h2><p className="sub">Which worker ran each job</p></div>
          {s.gpus.length === 0 ? <p className="empty">No job has started in this period.</p> : (
            <div className="an-scroll"><table className="an-t"><thead><tr><th>Worker</th><th className="r">Jobs</th><th className="r">Audio</th><th className="r">Avg render</th><th className="r">Speed</th><th className="r">Reliability</th></tr></thead>
              <tbody>{s.gpus.map((g) => {
                const rel = successRate({ done: g.done, failed: g.failed });
                return (
                  <tr key={g.name}><td><span className="an-who">{g.name}</span></td><td className="r num">{n0(g.jobs)}</td><td className="r num">{(g.audio_seconds / 3600).toFixed(1)} h</td>
                    <td className="r num">{g.done ? clock(g.render_seconds / g.done) : "–"}</td><td className="r num">{g.render_seconds ? `${(g.audio_seconds / g.render_seconds).toFixed(1)}×` : "–"}</td>
                    <td className="r"><span className={`an-pbar ${rel < 90 ? "warn" : ""}`}><i style={{ width: `${rel}%` }} /></span><span className="mono">{rel}%</span></td></tr>
                );
              })}</tbody></table></div>
          )}
        </section>
        <section className="an-card an-s5">
          <div><h2>Queue wait</h2><p className="sub">From queued to started</p></div>
          <div className="an-nums"><div><b>{Math.round(w.median)} s</b><span>Median wait</span></div><div><b>{Math.round(w.p95)} s</b><span>95th percentile</span></div><div><b>{pct(w.within_10s, w.samples)}%</b><span>Started within 10 s</span></div></div>
          <WaitChart wait={w} />
        </section>

        {isAdmin && scope === "all" && s.users && (
          <section className="an-card an-s7">
            <div><h2>Top users</h2><p className="sub">Admin view</p></div>
            <div className="an-scroll"><table className="an-t"><thead><tr><th>User</th><th className="r">Jobs</th><th className="r">Characters</th><th className="r">Audio</th><th className="r">Cloned voices</th><th className="r">Last active</th></tr></thead>
              <tbody>{s.users.map((u) => (
                <tr key={u.name}><td><span className="an-who"><Avatar name={u.name} size={26} />{u.name}</span></td><td className="r num">{n0(u.jobs)}</td><td className="r num">{n0(u.chars)}</td>
                  <td className="r num">{Math.round(u.audio_seconds / 60)} min</td><td className="r num">{u.cloned_voices || "–"}</td><td className="r muted">{ago(u.last_active, s.generated_at)}</td></tr>
              ))}</tbody></table></div>
          </section>
        )}
        <section className="an-card an-s5">
          <div><h2>Why jobs fail</h2><p className="sub">Most common errors</p></div>
          {s.errors.length === 0 ? <p className="empty">No failures in this period.</p> : s.errors.map((e) => (
            <div className="an-fail" key={e.error}><span className="cnt">{e.count}</span><span className="msg">{e.error}<small>last seen {ago(e.last, s.generated_at)}</small></span></div>
          ))}
        </section>
      </div>
    </div>
  );
}
