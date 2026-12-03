import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { CalendarClock, Play, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { INTERVALS, intervalLabel, jobTarget } from "../components/JobTools";
import { ErrorBanner, StatusBadge } from "../components/shared";

const fmt = (ts: number) => new Date(ts * 1000).toLocaleString();

export default function SchedulesPage() {
  const [schedules, setSchedules] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = () => api.get("/schedules").then(setSchedules).catch((e: Error) => setError(e.message));

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 15000);
    return () => clearInterval(timer);
  }, []);

  const act = async (request: Promise<unknown>) => {
    setError(null);
    try {
      await request;
    } catch (e) {
      setError((e as Error).message);
    }
    refresh();
  };

  return (
    <div className="space-y-4">
      <header>
        <h1 className="page-title">Schedules</h1>
        <p className="text-sm text-zinc-500">
          Crawls that re-run on their own while the server is up. Add one from a job with Repeat; compare runs on the job page.
        </p>
      </header>

      <ErrorBanner message={error} />

      {schedules?.length === 0 && (
        <div className="card flex min-h-40 flex-col items-center justify-center gap-3 p-5 text-center">
          <span className="grid h-10 w-10 place-items-center rounded-lg bg-surface-overlay text-accent">
            <CalendarClock size={20} aria-hidden="true" />
          </span>
          <p className="text-sm text-zinc-400">
            No schedules yet. Open a finished job in <Link className="text-accent hover:underline" to="/jobs">Jobs</Link> and choose Repeat.
          </p>
        </div>
      )}

      {!!schedules?.length && (
        <div className="card table-scroll" role="region" aria-label="Schedules" tabIndex={0}>
          <table className="w-full min-w-[760px] text-sm">
            <thead>
              <tr className="border-b border-surface-border text-left text-xs text-zinc-500">
                <th className="px-3 py-2">Crawl</th>
                <th className="px-3 py-2">Repeats</th>
                <th className="px-3 py-2">Next run</th>
                <th className="px-3 py-2">Last run</th>
                <th className="px-3 py-2">On</th>
                <th className="px-3 py-2 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {schedules.map((s) => (
                <tr key={s.id} className="border-b border-surface-border/50">
                  <td className="max-w-[260px] px-3 py-2">
                    <span className="block truncate text-zinc-100" title={s.name}>{s.name}</span>
                    <span className="block truncate text-xs text-zinc-500"><span className="capitalize">{s.job_type}</span> · {jobTarget({ payload: s.payload })}</span>
                  </td>
                  <td className="px-3 py-2">
                    <select
                      className="input !w-auto !py-1 text-xs"
                      aria-label={`How often ${s.name} runs`}
                      value={s.interval_minutes}
                      onChange={(e) => act(api.patch(`/schedules/${s.id}`, { interval_minutes: Number(e.target.value) }))}
                    >
                      {!INTERVALS.some(([m]) => m === s.interval_minutes) && (
                        <option value={s.interval_minutes}>{intervalLabel(s.interval_minutes)}</option>
                      )}
                      {INTERVALS.map(([m, label]) => <option key={m} value={m}>{label}</option>)}
                    </select>
                  </td>
                  <td className="px-3 py-2 text-xs text-zinc-400">{s.enabled ? fmt(s.next_run_at) : "Paused"}</td>
                  <td className="px-3 py-2 text-xs">
                    {s.last_job_id && s.last_status ? (
                      <Link to={`/jobs/${s.last_job_id}`} className="inline-flex items-center gap-2 hover:underline">
                        <StatusBadge status={s.last_status} />
                        <span className="text-zinc-400">{fmt(s.last_run_at)}</span>
                      </Link>
                    ) : <span className="text-zinc-500">Not yet</span>}
                    {s.last_error && <span role="alert" className="mt-1 block text-red-300">{s.last_error}</span>}
                  </td>
                  <td className="px-3 py-2">
                    <input
                      type="checkbox"
                      className="accent-orange-500"
                      aria-label={`${s.name} is on`}
                      checked={s.enabled}
                      onChange={(e) => act(api.patch(`/schedules/${s.id}`, { enabled: e.target.checked }))}
                    />
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex justify-end gap-1">
                      <button className="btn-ghost !p-1.5" title="Run now" aria-label={`Run ${s.name} now`}
                        onClick={() => act(api.post(`/schedules/${s.id}/run`))}>
                        <Play size={14} />
                      </button>
                      <button
                        className="btn-ghost !p-1.5 text-red-400"
                        title="Delete schedule"
                        aria-label={`Delete schedule ${s.name}`}
                        onClick={() => window.confirm(`Stop repeating ${s.name}? Past runs are kept.`) && act(api.delete(`/schedules/${s.id}`))}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
