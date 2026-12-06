"use client";

import { useCallback, useEffect, useState } from "react";

type Job = {
  id: string;
  created_at: number;
  url: string;
  minutes: number;
  llm: "anthropic" | "openai";
  status: "queued" | "running" | "done" | "error";
  step: string;
  progress: number;
  title: string | null;
  error: string | null;
};

const LLMS = { anthropic: "Claude (Anthropic)", openai: "GPT (OpenAI)" };

export default function Home() {
  const [url, setUrl] = useState("");
  const [minutes, setMinutes] = useState(2);
  const [llm, setLlm] = useState<Job["llm"]>("anthropic");
  const [job, setJob] = useState<Job | null>(null);
  const [history, setHistory] = useState<Job[]>([]);
  const [error, setError] = useState("");

  const loadHistory = useCallback(() => {
    fetch("/api/jobs").then((r) => r.json()).then(setHistory).catch(() => {});
  }, []);
  useEffect(loadHistory, [loadHistory]);

  const busy = job?.status === "queued" || job?.status === "running";
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(async () => {
      const next: Job = await fetch(`/api/jobs/${job!.id}`).then((r) => r.json());
      setJob(next);
      if (next.status === "done" || next.status === "error") loadHistory();
    }, 2000);
    return () => clearInterval(t);
  }, [busy, job, loadHistory]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const r = await fetch("/api/jobs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url, minutes, llm }),
    }).catch(() => null);
    if (!r?.ok) return setError(r ? "Check the link: it must be an arXiv or PDF URL." : "Backend offline. Start the API on :8000.");
    const { id } = await r.json();
    setJob({ id, status: "queued", step: "Queued", progress: 0 } as Job);
    loadHistory();
  }

  return (
    <div className="monitor">
      <div className="bezel">
        <main className="screen">
          <header>
            <p className="kicker">Research → Whiteboard Transmitter</p>
            <h1 className="chrome">PAPER<span>▸</span>BOARD</h1>
          </header>
  
          <form onSubmit={submit} className="panel">
            <label htmlFor="url">Paper link</label>
            <input id="url" type="url" required placeholder="https://arxiv.org/abs/1706.03762"
              value={url} onChange={(e) => setUrl(e.target.value)} />
  
            <div className="row">
              <div className="field">
                <label htmlFor="minutes">Runtime</label>
                <input id="minutes" type="range" min={1} max={5} step={1} value={minutes}
                  onChange={(e) => setMinutes(+e.target.value)} aria-valuetext={`${minutes} minutes`} />
                <output htmlFor="minutes" className="readout">0{minutes}:00 MIN</output>
              </div>
              <div className="field">
                <label htmlFor="llm">Brain</label>
                <select id="llm" value={llm} onChange={(e) => setLlm(e.target.value as Job["llm"])}>
                  {Object.entries(LLMS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
                <label>Voice</label>
                <div className="fixed">smallest.ai · Lightning</div>
              </div>
            </div>
  
            <button type="submit" disabled={busy}>{busy ? "Transmitting…" : "▶ Engage"}</button>
            {error && <p className="term err" role="alert">&gt; ERROR: {error}</p>}
          </form>
  
          {job && (
            <section className="panel" aria-live="polite">
              {job.status === "error"
                ? <p className="term err">&gt; FAILED: {job.error}</p>
                : <p className="term">&gt; {job.step.toUpperCase()}{busy && <span className="cursor">_</span>}</p>}
              {busy && <div className="bar"><div style={{ width: `${Math.round(job.progress * 100)}%` }} /></div>}
              {job.status === "done" && (
                <>
                  {job.title && <h2>{job.title}</h2>}
                  <video key={job.id} controls src={`/api/output/${job.id}/video.mp4`} />
                </>
              )}
            </section>
          )}
  
          {history.length > 0 && (
            <section>
              <h2 className="chrome small">Tape archive</h2>
              <ul className="tapes">
                {history.map((h) => (
                  <li key={h.id}>
                    <button className={`tape ${h.status}`} onClick={() => setJob(h)} disabled={h.id === job?.id}>
                      <span className="reels" aria-hidden="true"><i /><i /></span>
                      <span className="label">{h.title ?? h.url.replace(/^https?:\/\//, "")}</span>
                      <span className="meta">
                        {new Date(h.created_at * 1000).toLocaleDateString()} · {h.minutes} min · {h.llm} · {h.status}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </main>
      </div>
      <div className="chin" aria-hidden="true">
        <span className="badge">PB-3000</span>
        <span className="vents" />
        <span className="led" />
      </div>
    </div>
  );
}
