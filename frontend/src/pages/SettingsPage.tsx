import { useEffect, useState } from "react";
import { Bell, Check, Loader2, Save, Send, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { ErrorBanner } from "../components/shared";
import { JsonBlock } from "../components/JsonBlock";

const PROVIDER_EXAMPLES = [
  "openai/gpt-4o-mini",
  "anthropic/claude-sonnet-5",
  "gemini/gemini-2.0-flash",
  "groq/llama-3.3-70b-versatile",
  "ollama/llama3.3",
  "deepseek/deepseek-chat",
];

export default function SettingsPage() {
  const [settings, setSettings] = useState<any>(null);
  const [form, setForm] = useState<Record<string, any>>({});
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [meta, setMeta] = useState<any>(null);
  const [profiles, setProfiles] = useState<any[]>([]);
  const [expanded, setExpanded] = useState<number | null>(null);

  useEffect(() => {
    api.get("/settings").then((s) => {
      setSettings(s);
      setForm({
        llm_provider: s.llm_provider,
        llm_api_token: s.llm_api_token,
        llm_base_url: s.llm_base_url,
        llm_temperature: s.llm_temperature,
        llm_max_tokens: s.llm_max_tokens,
      });
    });
    api.get("/meta").then(setMeta).catch(() => {});
    api.get("/profiles").then(setProfiles).catch(() => {});
  }, []);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const s = await api.put("/settings", form);
      setSettings(s);
      setSaved(true);
      setTimeout(() => setSaved(false), 1500);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  if (!settings) return <p className="text-sm text-zinc-500">Loading…</p>;

  return (
    <div className="space-y-6 max-w-2xl">
      <header>
        <h1 className="page-title">Settings</h1>
        <p className="text-sm text-zinc-500">
          LLM provider for extraction, filtering, schema generation and Q&A
          {meta?.crawl4ai_version && <> · crawl4ai v{meta.crawl4ai_version}</>}
        </p>
      </header>

      <div className="card p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold text-zinc-200">LLM provider</h3>
          {settings.llm_configured ? (
            <span className="text-xs text-green-400 flex items-center gap-1">
              <Check size={13} /> configured
            </span>
          ) : (
            <span className="text-xs text-yellow-400">not configured — LLM features disabled</span>
          )}
        </div>
        <div>
          <label className="label">Provider (LiteLLM format)</label>
          <input
            className="input"
            list="providers"
            placeholder="openai/gpt-4o-mini"
            value={form.llm_provider ?? ""}
            onChange={(e) => setForm({ ...form, llm_provider: e.target.value })}
          />
          <datalist id="providers">
            {PROVIDER_EXAMPLES.map((p) => (
              <option key={p} value={p} />
            ))}
          </datalist>
        </div>
        <div>
          <label className="label">API key (stored locally in data/settings.json)</label>
          <input
            className="input font-mono"
            type="password"
            placeholder="sk-…  (empty for Ollama / env vars)"
            value={form.llm_api_token ?? ""}
            onChange={(e) => setForm({ ...form, llm_api_token: e.target.value })}
          />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label className="label">Base URL (optional)</label>
            <input
              className="input"
              placeholder="http://localhost:11434"
              value={form.llm_base_url ?? ""}
              onChange={(e) => setForm({ ...form, llm_base_url: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="label">Temperature</label>
              <input
                type="number"
                step={0.1}
                className="input"
                value={form.llm_temperature ?? ""}
                onChange={(e) =>
                  setForm({ ...form, llm_temperature: e.target.value === "" ? null : Number(e.target.value) })
                }
              />
            </div>
            <div>
              <label className="label">Max tokens</label>
              <input
                type="number"
                className="input"
                value={form.llm_max_tokens ?? ""}
                onChange={(e) =>
                  setForm({ ...form, llm_max_tokens: e.target.value === "" ? null : Number(e.target.value) })
                }
              />
            </div>
          </div>
        </div>
        <ErrorBanner message={error} />
        <button className="btn-primary" onClick={save} disabled={saving}>
          {saving ? <Loader2 size={15} className="animate-spin" /> : saved ? <Check size={15} /> : <Save size={15} />}
          {saved ? "Saved" : "Save settings"}
        </button>
      </div>

      <Notifications initialUrl={settings.webhook_url ?? ""} />

      <div className="card p-5 space-y-3">
        <h3 className="text-sm font-semibold text-zinc-200">Crawl presets</h3>
        <p className="text-xs text-zinc-400">
          Named copies of the crawl settings. Save and apply them from the Presets menu in Crawl settings on
          Scrape, Batch crawl or Deep crawl.
        </p>
        {profiles.length === 0 && <p className="text-sm text-zinc-400">No presets saved yet.</p>}
        {profiles.map((p) => (
          <div key={p.id} className="rounded-lg border border-surface-border">
            <div className="flex items-center gap-2 px-3 py-2">
              <button className="text-sm text-zinc-200 hover:text-accent" onClick={() => setExpanded(expanded === p.id ? null : p.id)}>
                {p.name}
              </button>
              <span className="text-xs text-zinc-600">{new Date(p.updated_at * 1000).toLocaleDateString()}</span>
              <button
                className="btn-ghost !p-1.5 text-red-400 ml-auto"
                aria-label={`Delete preset ${p.name}`}
                onClick={async () => {
                  await api.delete(`/profiles/${p.id}`);
                  setProfiles(await api.get("/profiles"));
                }}
              >
                <Trash2 size={13} />
              </button>
            </div>
            {expanded === p.id && (
              <div className="px-3 pb-3">
                <JsonBlock data={p.config} />
              </div>
            )}
          </div>
        ))}
      </div>

      <div className="card p-5">
        <h3 className="text-sm font-semibold text-zinc-200 mb-1">Security note</h3>
        <p className="text-xs text-zinc-500 leading-relaxed">
          This server executes arbitrary JavaScript in a browser and can read local files via file:// URLs. It binds to
          127.0.0.1 by default — do not expose it to untrusted networks.
        </p>
      </div>
    </div>
  );
}

function Notifications({ initialUrl }: { initialUrl: string }) {
  const [url, setUrl] = useState(initialUrl);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const supported = "Notification" in window;
  const [permission, setPermission] = useState(supported ? Notification.permission : "denied");

  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    setError(null);
    setStatus(null);
    try {
      await action();
      setStatus(done);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card p-5 space-y-4">
      <h3 className="text-sm font-semibold text-zinc-200">Notifications</h3>
      <div>
        <label className="label" htmlFor="webhook-url">Webhook URL</label>
        <input
          id="webhook-url"
          className="input font-mono"
          inputMode="url"
          placeholder="https://hooks.example.com/crawl-finished"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <p className="mt-1 text-xs text-zinc-400">
          Receives a JSON POST when any job finishes, including scheduled runs: job id, name, status, target and page counts.
          Leave empty to turn off.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button className="btn-primary" disabled={busy} onClick={() => run(() => api.put("/settings", { webhook_url: url.trim() }), "Webhook saved.")}>
          <Save size={15} /> Save webhook
        </button>
        <button className="btn-secondary" disabled={busy || !initialUrl && !url.trim()}
          onClick={() => run(async () => {
            await api.put("/settings", { webhook_url: url.trim() });
            await api.post("/settings/webhook/test");
          }, "Test delivered.")}>
          <Send size={15} /> Send test
        </button>
      </div>
      {status && <p role="status" className="text-sm text-green-400">{status}</p>}
      <ErrorBanner message={error} />

      <div className="flex flex-wrap items-center gap-3 border-t border-surface-border pt-4">
        <div className="min-w-0 flex-1">
          <p className="text-sm text-zinc-200">Desktop notifications</p>
          <p className="text-xs text-zinc-400">
            {!supported ? "This browser does not support notifications."
              : permission === "granted" ? "On: crawls you start or watch in this browser notify you when they end while the tab is in the background."
              : permission === "denied" ? "Blocked in this browser's site settings."
              : "Get a notification when a crawl ends while this tab is in the background."}
          </p>
        </div>
        {supported && permission === "default" && (
          <button className="btn-secondary" onClick={() => Notification.requestPermission().then(setPermission)}>
            <Bell size={15} /> Turn on
          </button>
        )}
      </div>
    </div>
  );
}
