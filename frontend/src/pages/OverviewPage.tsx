import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import clsx from "clsx";
import { Loader2, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { ErrorBanner } from "../components/shared";

// Validated with the dataviz palette checker on the card surface (#141417): CVD ΔE 20.7.
const OK_COLOR = "#338ced";
const FAILED_COLOR = "#eb6263";

interface Day { day: string; ok: number; failed: number }

function formatBytes(bytes: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(unit && value < 10 ? 1 : 0)} ${units[unit]}`;
}

const dayLabel = (iso: string, options: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" }) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, options);

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="card p-4">
      <p className="text-xs text-zinc-400">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums text-zinc-100">{value}</p>
      {note && <p className="mt-0.5 text-xs text-zinc-500">{note}</p>}
    </div>
  );
}

function Swatch({ color }: { color: string }) {
  return <span aria-hidden="true" className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: color }} />;
}

function ActivityChart({ days }: { days: Day[] }) {
  const [asTable, setAsTable] = useState(false);
  const max = Math.max(1, ...days.map((d) => d.ok + d.failed));
  const total = days.reduce((n, d) => n + d.ok + d.failed, 0);
  const last = days.length - 1;

  return (
    <section className="card space-y-3 p-4" aria-labelledby="activity-title">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="activity-title" className="text-sm font-semibold text-zinc-200">Pages crawled, last {days.length} days</h2>
        <div className="flex items-center gap-3 text-xs text-zinc-300">
          <span className="inline-flex items-center gap-1.5"><Swatch color={OK_COLOR} /> Succeeded</span>
          <span className="inline-flex items-center gap-1.5"><Swatch color={FAILED_COLOR} /> Failed</span>
          <button className="btn-ghost !px-2 !py-1 text-xs" aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>
            {asTable ? "Chart" : "Table"}
          </button>
        </div>
      </div>

      {total === 0 && <p className="text-sm text-zinc-400">No pages crawled in this period.</p>}

      {total > 0 && asTable && (
        <div className="table-scroll max-h-64">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-surface-border text-left text-zinc-500">
                <th className="px-2 py-1">Day</th><th className="px-2 py-1 text-right">Succeeded</th><th className="px-2 py-1 text-right">Failed</th>
              </tr>
            </thead>
            <tbody>
              {days.map((d) => (
                <tr key={d.day} className="border-b border-surface-border/50 tabular-nums text-zinc-300">
                  <td className="px-2 py-1">{dayLabel(d.day, { weekday: "short", month: "short", day: "numeric" })}</td>
                  <td className="px-2 py-1 text-right">{d.ok}</td>
                  <td className="px-2 py-1 text-right">{d.failed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {total > 0 && !asTable && (
        <div>
          <div className="relative flex h-40 items-end gap-1 border-b border-surface-border pt-5 sm:gap-2">
            <span className="absolute left-0 top-0 text-[11px] tabular-nums text-zinc-500">{max} pages</span>
            <span aria-hidden="true" className="absolute inset-x-0 top-5 border-t border-dashed border-surface-border" />
            {days.map((d, i) => (
              <div
                key={d.day}
                tabIndex={0}
                aria-label={`${dayLabel(d.day)}: ${d.ok} succeeded, ${d.failed} failed`}
                className="group relative flex h-full min-w-0 flex-1 flex-col justify-end gap-[2px] rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                {d.failed > 0 && (
                  <span className="w-full rounded-t" style={{ height: `${(100 * d.failed) / max}%`, background: FAILED_COLOR }} />
                )}
                {d.ok > 0 && (
                  <span className={clsx("w-full", !d.failed && "rounded-t")} style={{ height: `${(100 * d.ok) / max}%`, background: OK_COLOR }} />
                )}
                <span
                  role="tooltip"
                  className={clsx(
                    "pointer-events-none absolute bottom-full z-10 mb-1 hidden whitespace-nowrap rounded-md border border-surface-border bg-surface-overlay px-2 py-1 text-xs text-zinc-200 shadow-lg group-hover:block group-focus:block",
                    i < 2 ? "left-0" : i > last - 2 ? "right-0" : "left-1/2 -translate-x-1/2"
                  )}
                >
                  <span className="block font-medium">{dayLabel(d.day, { weekday: "short", month: "short", day: "numeric" })}</span>
                  <span className="flex items-center gap-1.5 tabular-nums"><Swatch color={OK_COLOR} /> {d.ok} succeeded</span>
                  <span className="flex items-center gap-1.5 tabular-nums"><Swatch color={FAILED_COLOR} /> {d.failed} failed</span>
                </span>
              </div>
            ))}
          </div>
          <div className="mt-1 flex justify-between text-[11px] text-zinc-500" aria-hidden="true">
            <span>{dayLabel(days[0].day)}</span>
            <span>{dayLabel(days[last].day)}</span>
          </div>
        </div>
      )}
    </section>
  );
}

function TopHosts({ hosts }: { hosts: { host: string; pages: number }[] }) {
  const max = Math.max(1, ...hosts.map((h) => h.pages));
  return (
    <section className="card space-y-3 p-4" aria-labelledby="hosts-title">
      <h2 id="hosts-title" className="text-sm font-semibold text-zinc-200">Most crawled sites</h2>
      {hosts.length === 0 && <p className="text-sm text-zinc-400">Nothing crawled yet.</p>}
      <ul className="space-y-2 text-sm">
        {hosts.map((h) => (
          <li key={h.host} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)_auto] items-center gap-3">
            <Link to={`/search?q=${encodeURIComponent(h.host)}`} className="truncate text-zinc-300 hover:text-accent" title={h.host}>{h.host}</Link>
            <span aria-hidden="true" className="h-2 rounded-r" style={{ width: `${(100 * h.pages) / max}%`, background: OK_COLOR }} />
            <span className="text-right tabular-nums text-zinc-300">{h.pages.toLocaleString()}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function StorageCleanup({ bytes, onCleaned }: { bytes: number; onCleaned: () => void }) {
  const [days, setDays] = useState(30);
  const [keepNamed, setKeepNamed] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const clean = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const body = { older_than_days: days, keep_named: keepNamed };
      const { count } = await api.post("/jobs/cleanup", { ...body, dry_run: true });
      if (!count) {
        setMessage(`No finished jobs are older than ${days} days.`);
      } else if (window.confirm(`Delete ${count} ${count === 1 ? "job" : "jobs"} older than ${days} days, with their results and artifacts?`)) {
        const result = await api.post("/jobs/cleanup", body);
        setMessage(`Deleted ${result.count} ${result.count === 1 ? "job" : "jobs"}.`);
        onCleaned();
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card space-y-3 p-4" aria-labelledby="storage-title">
      <div>
        <h2 id="storage-title" className="text-sm font-semibold text-zinc-200">Storage</h2>
        <p className="text-xs text-zinc-400">{formatBytes(bytes)} used by jobs, results and artifacts.</p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className="label" htmlFor="cleanup-days">Delete finished jobs older than (days)</label>
          <input id="cleanup-days" type="number" min={1} max={3650} className="input !w-28"
            value={days} onChange={(e) => setDays(Math.max(1, Number(e.target.value) || 1))} />
        </div>
        <label className="flex min-h-10 cursor-pointer items-center gap-2 text-xs text-zinc-300">
          <input type="checkbox" className="accent-orange-500" checked={keepNamed} onChange={(e) => setKeepNamed(e.target.checked)} />
          Keep named jobs
        </label>
        <button className="btn-secondary text-red-300 border-red-900/70 hover:border-red-700 hover:bg-red-950/40" onClick={clean} disabled={busy}>
          {busy ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <Trash2 size={14} aria-hidden="true" />}
          Clean up
        </button>
      </div>
      {message && <p role="status" className="text-sm text-zinc-300">{message}</p>}
      <ErrorBanner message={error} />
    </section>
  );
}

export default function OverviewPage() {
  const [stats, setStats] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => api.get("/stats").then(setStats).catch((e: Error) => setError(e.message));

  useEffect(() => {
    refresh();
  }, []);

  if (!stats) return error ? <ErrorBanner message={error} /> : <p className="text-sm text-zinc-400" role="status">Loading overview…</p>;

  const rate = stats.pages ? `${((100 * stats.pages_ok) / stats.pages).toFixed(1)}%` : "—";
  const failedJobs = stats.jobs_by_status.failed ?? 0;
  return (
    <div className="space-y-4">
      <header>
        <h1 className="page-title">Overview</h1>
        <p className="text-sm text-zinc-500">Everything this workspace has crawled.</p>
      </header>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Jobs" value={stats.jobs.toLocaleString()} note={`${stats.running} running · ${failedJobs} failed`} />
        <Tile label="Pages crawled" value={stats.pages.toLocaleString()} note={`${(stats.pages - stats.pages_ok).toLocaleString()} failed`} />
        <Tile label="Page success rate" value={rate} />
        <Tile label="Storage used" value={formatBytes(stats.storage_bytes)} />
      </div>

      <ActivityChart days={stats.activity} />

      <div className="grid gap-4 lg:grid-cols-2">
        <TopHosts hosts={stats.top_hosts} />
        <StorageCleanup bytes={stats.storage_bytes} onCleaned={refresh} />
      </div>
    </div>
  );
}
