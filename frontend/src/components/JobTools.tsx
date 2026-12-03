import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import clsx from "clsx";
import { CalendarClock, Check, ChevronDown, GitCompare, Loader2, Pencil, X } from "lucide-react";
import { api, prune } from "../lib/api";
import { CopyButton } from "./JsonBlock";
import { ErrorBanner } from "./shared";

export const INTERVALS: [number, string][] = [
  [60, "Every hour"],
  [360, "Every 6 hours"],
  [1440, "Every day"],
  [10080, "Every week"],
];

export function intervalLabel(minutes: number) {
  return INTERVALS.find(([m]) => m === minutes)?.[1] ?? `Every ${minutes} min`;
}

/** What a job crawled, in a few words. */
export function jobTarget(job: any): string {
  const p = job.payload ?? {};
  return p.url ?? p.start_url ?? (Array.isArray(p.urls) ? `${p.urls.length} URLs` : "");
}

/** Jobs with the same key are runs of the same crawl. */
const runKey = (job: any) => {
  const p = job.payload ?? {};
  return JSON.stringify([job.type, p.url ?? p.start_url ?? p.urls ?? null, p.query ?? null]);
};

export function JobName({ job, onRenamed }: { job: any; onRenamed: (job: any) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    try {
      onRenamed(await api.patch(`/jobs/${job.id}`, { label: draft }));
      setDraft(null);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (draft !== null) {
    return (
      <form onSubmit={save} className="flex flex-wrap items-center gap-2">
        <input
          autoFocus
          className="input h-9 max-w-md"
          aria-label="Job name"
          maxLength={120}
          placeholder="Name this job (empty to clear)"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => event.key === "Escape" && setDraft(null)}
        />
        <button type="submit" className="btn-secondary !py-1.5 text-xs"><Check size={14} aria-hidden="true" /> Save</button>
        <button type="button" className="btn-ghost !p-2" aria-label="Cancel renaming" onClick={() => setDraft(null)}>
          <X size={14} aria-hidden="true" />
        </button>
        {error && <span role="alert" className="text-xs text-red-300">{error}</span>}
      </form>
    );
  }
  return (
    <div className="flex min-w-0 items-center gap-1">
      <h1 className={clsx("page-title truncate", !job.label && "font-mono")}>{job.label || job.id}</h1>
      <button className="btn-ghost !p-1.5" aria-label="Rename job" title="Rename job" onClick={() => setDraft(job.label ?? "")}>
        <Pencil size={14} aria-hidden="true" />
      </button>
    </div>
  );
}

export function ScheduleMenu({ jobId }: { jobId: string }) {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const create = async (minutes: number) => {
    try {
      await api.post("/schedules", { job_id: jobId, interval_minutes: minutes });
      navigate("/schedules");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <details className="relative">
      <summary className="btn-secondary cursor-pointer list-none !py-1.5 text-xs [&::-webkit-details-marker]:hidden">
        <CalendarClock size={14} aria-hidden="true" /> Repeat <ChevronDown size={13} aria-hidden="true" />
      </summary>
      <div className="card absolute right-0 z-10 mt-1 w-60 p-1 shadow-xl shadow-black/40">
        <p className="px-3 py-1.5 text-xs text-zinc-400">Re-run this crawl automatically with the same settings.</p>
        {INTERVALS.map(([minutes, label]) => (
          <button
            key={minutes}
            type="button"
            className="block w-full rounded-md px-3 py-2 text-left text-sm text-zinc-100 hover:bg-surface-overlay"
            onClick={() => create(minutes)}
          >
            {label}
          </button>
        ))}
        {error && <p role="alert" className="px-3 py-1.5 text-xs text-red-300">{error}</p>}
      </div>
    </details>
  );
}

interface PageRef { url: string; index: number }

/** A page in this job opens in the preview; a page in another job links there. */
function PageLink({ jobId, page, current, onSelect }: { jobId: string; page: PageRef; current: string; onSelect: (index: number) => void }) {
  const className = "min-w-0 break-all text-left text-accent hover:underline";
  return jobId === current
    ? <button type="button" className={className} onClick={() => onSelect(page.index)}>{page.url}</button>
    : <Link className={className} to={`/jobs/${jobId}?result=${page.index}`}>{page.url}</Link>;
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  if (!count) return null;
  return (
    <section className="space-y-1">
      <h3 className="text-sm font-medium text-zinc-200">{title} <span className="font-normal text-zinc-400">({count})</span></h3>
      <ul className="max-h-60 space-y-1 overflow-auto text-xs">{children}</ul>
    </section>
  );
}

export function CompareRuns({ job, onSelect }: { job: any; onSelect: (index: number) => void }) {
  const [runs, setRuns] = useState<any[]>([]);
  const [other, setOther] = useState("");
  const [report, setReport] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    // ponytail: matches among the 100 most recent jobs the list endpoint returns.
    api.get("/jobs", controller.signal).then((jobs: any[]) => {
      const same = jobs.filter((j) => j.id !== job.id && j.completed_urls > 0 && runKey(j) === runKey(job));
      setRuns(same);
      setOther((same.find((j) => j.created_at < job.created_at) ?? same[0])?.id ?? "");
    }).catch(() => {});
    return () => controller.abort();
  }, [job.id]);

  if (!runs.length) return null;

  const compare = async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await api.get(`/jobs/${job.id}/compare/${other}`));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const link = (jobId: string) => (page: PageRef) => (
    <PageLink jobId={jobId} page={page} current={job.id} onSelect={onSelect} />
  );
  const fmt = (ts: number) => new Date(ts * 1000).toLocaleString();

  return (
    <section className="card space-y-3 p-4" aria-labelledby="compare-title">
      <h2 id="compare-title" className="text-sm font-semibold text-zinc-300">Compare runs</h2>
      <div className="flex flex-wrap items-center gap-2">
        <select className="input !w-auto" aria-label="Run to compare with" value={other} onChange={(e) => { setOther(e.target.value); setReport(null); }}>
          {runs.map((run) => (
            <option key={run.id} value={run.id}>
              {fmt(run.created_at)} · {run.label || run.id} · {run.completed_urls} pages
            </option>
          ))}
        </select>
        <button className="btn-secondary !py-1.5 text-xs" onClick={compare} disabled={loading || !other}>
          {loading ? <Loader2 size={14} className="animate-spin" aria-hidden="true" /> : <GitCompare size={14} aria-hidden="true" />}
          Compare
        </button>
      </div>
      <ErrorBanner message={error} />
      {report && (
        <div className="space-y-3">
          <p className="text-sm text-zinc-300" role="status">
            From {fmt(report.base.created_at)} to {fmt(report.target.created_at)}:{" "}
            {report.added.length} new · {report.removed.length} gone · {report.changed.length} changed ·{" "}
            {report.now_failing.length} now failing · {report.unchanged} unchanged
          </p>
          <Section title="New pages" count={report.added.length}>
            {report.added.map((p: PageRef) => <li key={p.url}>{link(report.target.id)(p)}</li>)}
          </Section>
          <Section title="Gone" count={report.removed.length}>
            {report.removed.map((p: PageRef) => <li key={p.url}>{link(report.base.id)(p)}</li>)}
          </Section>
          <Section title="Content changed" count={report.changed.length}>
            {report.changed.map((p: PageRef & { delta_chars: number }) => (
              <li key={p.url} className="flex flex-wrap gap-x-2">
                {link(report.target.id)(p)}
                <span className={p.delta_chars >= 0 ? "text-green-400" : "text-red-400"}>
                  {p.delta_chars >= 0 ? "+" : "−"}{Math.abs(p.delta_chars).toLocaleString()} chars
                </span>
              </li>
            ))}
          </Section>
          <Section title="Now failing" count={report.now_failing.length}>
            {report.now_failing.map((p: PageRef & { status_code?: number }) => (
              <li key={p.url} className="flex flex-wrap gap-x-2">{link(report.target.id)(p)}<span className="text-red-400">{p.status_code ?? "failed"}</span></li>
            ))}
          </Section>
          <Section title="Fixed" count={report.now_ok.length}>
            {report.now_ok.map((p: PageRef) => <li key={p.url}>{link(report.target.id)(p)}</li>)}
          </Section>
        </div>
      )}
    </section>
  );
}

export function SiteAudit({ jobId, onSelect }: { jobId: string; onSelect: (index: number) => void }) {
  const [audit, setAudit] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    if (audit) return;
    setError(null);
    api.get(`/jobs/${jobId}/audit`).then(setAudit).catch((e: Error) => setError(e.message));
  };
  const link = (page: PageRef) => <PageLink jobId={jobId} page={page} current={jobId} onSelect={onSelect} />;
  const groups = (items: { key: string; pages: PageRef[] }[], label: (key: string) => string) =>
    items.map((group) => (
      <li key={group.key} className="space-y-0.5">
        <span className="text-zinc-300">{label(group.key)}</span>
        <ul className="ml-3 space-y-0.5">{group.pages.map((p) => <li key={p.index}>{link(p)}</li>)}</ul>
      </li>
    ));
  const issues = audit
    ? ["broken", "missing_title", "missing_description", "duplicate_titles", "duplicate_content", "thin_content"]
      .reduce((n, key) => n + audit[key].length, 0)
    : 0;

  return (
    <details className="card p-4" onToggle={(event) => event.currentTarget.open && load()}>
      <summary className="cursor-pointer text-sm font-semibold text-zinc-300">Site audit</summary>
      <div className="mt-3 space-y-4">
        <ErrorBanner message={error} />
        {!audit && !error && <p className="text-sm text-zinc-400" role="status">Checking pages…</p>}
        {audit && issues === 0 && <p className="text-sm text-zinc-300">No issues found across {audit.pages} pages.</p>}
        {audit && (
          <>
            <Section title="Broken pages" count={audit.broken.length}>
              {audit.broken.map((p: any) => (
                <li key={p.index} className="space-y-0.5">
                  <div className="flex flex-wrap gap-x-2">{link(p)}<span className="text-red-400">{p.status_code ?? p.error ?? "failed"}</span></div>
                  {p.referrer_count > 0 && (
                    <p className="ml-3 break-all text-zinc-400">
                      Linked from {p.referrers.join(", ")}{p.referrer_count > p.referrers.length && ` and ${p.referrer_count - p.referrers.length} more`}
                    </p>
                  )}
                </li>
              ))}
            </Section>
            <Section title="Missing title" count={audit.missing_title.length}>
              {audit.missing_title.map((p: PageRef) => <li key={p.index}>{link(p)}</li>)}
            </Section>
            <Section title="Missing meta description" count={audit.missing_description.length}>
              {audit.missing_description.map((p: PageRef) => <li key={p.index}>{link(p)}</li>)}
            </Section>
            <Section title="Duplicate titles" count={audit.duplicate_titles.length}>
              {groups(audit.duplicate_titles, (title) => `“${title}”`)}
            </Section>
            <Section title="Duplicate content" count={audit.duplicate_content.length}>
              {groups(audit.duplicate_content, () => "Same markdown:")}
            </Section>
            <Section title="Thin content (under 100 words)" count={audit.thin_content.length}>
              {audit.thin_content.map((p: PageRef & { words: number }) => (
                <li key={p.index} className="flex flex-wrap gap-x-2">{link(p)}<span className="text-zinc-400">{p.words} words</span></li>
              ))}
            </Section>
          </>
        )}
      </div>
    </details>
  );
}

/** The job's request as a cURL command or a Python script against this server's API. */
export function ApiSnippets({ endpoint, payload }: { endpoint: string; payload: unknown }) {
  const [lang, setLang] = useState<"curl" | "python">("curl");
  const base = `${window.location.origin}/api`;
  const body = prune(payload) ?? {};
  const code = lang === "curl"
    ? `curl -X POST '${base}${endpoint}' \\\n  -H 'Content-Type: application/json' \\\n  -d '${JSON.stringify(body).replace(/'/g, "'\\''")}'\n\n# Then follow the job: curl ${base}/jobs/<job_id>`
    : `import json
import time

import requests

BASE = "${base}"
payload = json.loads(r"""
${JSON.stringify(body, null, 4)}
""")

job_id = requests.post(f"{BASE}${endpoint}", json=payload).json()["job_id"]
while (job := requests.get(f"{BASE}/jobs/{job_id}").json())["status"] not in ("completed", "failed", "cancelled"):
    time.sleep(2)

print(job["status"], job.get("error") or "")
for page in requests.get(f"{BASE}/jobs/{job_id}/results", params={"full": "true"}).json():
    print(page["url"], len(page.get("markdown") or ""))
`;
  return (
    <details className="card p-4">
      <summary className="cursor-pointer text-sm font-semibold text-zinc-300">Use from code</summary>
      <div className="mt-3 flex flex-wrap items-center gap-1">
        {(["curl", "python"] as const).map((id) => (
          <button key={id} className={`tab ${lang === id ? "tab-active" : ""}`} aria-pressed={lang === id} onClick={() => setLang(id)}>
            {id === "curl" ? "cURL" : "Python"}
          </button>
        ))}
        <span className="ml-auto"><CopyButton text={code} /></span>
      </div>
      <pre className="mt-2 overflow-auto whitespace-pre-wrap break-all text-xs font-mono text-zinc-300">{code}</pre>
    </details>
  );
}
