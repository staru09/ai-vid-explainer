"use client";

import { useCallback, useEffect, useState } from "react";
import TV from "./tv";

type Job = {
  id: string;
  created_at: number;
  url: string;
  seconds: number;
  llm: "anthropic" | "openai";
  style: "whiteboard" | "manim" | "infographic";
  status: "queued" | "running" | "done" | "error";
  step: string;
  progress: number;
  title: string | null;
  error: string | null;
};

const LLMS = { anthropic: "Claude (Anthropic)", openai: "GPT (OpenAI)" };
const STYLES = { whiteboard: "Whiteboard (hand-drawn)", manim: "Manim (3Blue1Brown-style)", infographic: "Animated infographic" };

export default function Home() {
  const [url, setUrl] = useState("");
  const [seconds, setSeconds] = useState(30);
  const [llm, setLlm] = useState<Job["llm"]>("anthropic");
  const [style, setStyle] = useState<Job["style"]>("whiteboard");
  const [job, setJob] = useState<Job | null>(null);
  const [history, setHistory] = useState<Job[]>([]);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState<string | null>(null);  // new title while renaming the shown video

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
      body: JSON.stringify({ url, seconds, llm, style }),
    }).catch(() => null);
    if (!r?.ok) return setError(r ? "Check the link: it must be an arXiv or PDF URL." : "Backend offline. Start the API on :8000.");
    const { id } = await r.json();
    setJob({ id, status: "queued", step: "Queued", progress: 0 } as Job);
    loadHistory();
  }

  async function rename(e: React.FormEvent) {
    e.preventDefault();
    if (!job || !draft?.trim()) return;
    const r = await fetch(`/api/jobs/${job.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: draft }),
    }).catch(() => null);
    if (!r?.ok) return setError("Could not rename the video.");
    setJob(await r.json());
    setDraft(null);
    loadHistory();
  }

  function show(h: Job) {
    setJob(h);
    setDraft(null);
  }

  return (
    <TV>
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
                <label htmlFor="seconds">Runtime</label>
                <input id="seconds" type="range" min={15} max={30} step={5} value={seconds}
                  onChange={(e) => setSeconds(+e.target.value)} aria-valuetext={`${seconds} seconds`} />
                <output htmlFor="seconds" className="readout">0:{String(seconds).padStart(2, "0")} MAX</output>
              </div>
              <div className="field">
                <label htmlFor="llm">Brain</label>
                <select id="llm" value={llm} onChange={(e) => setLlm(e.target.value as Job["llm"])}>
                  {Object.entries(LLMS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="style">Style</label>
                <select id="style" value={style} onChange={(e) => setStyle(e.target.value as Job["style"])}>
                  {Object.entries(STYLES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </div>
              <div className="field">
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
                  {draft === null ? (
                    <div className="titlebar">
                      <h2>{job.title ?? "Untitled"}</h2>
                      <button type="button" className="ghost" onClick={() => setDraft(job.title ?? "")}>✎ Rename</button>
                    </div>
                  ) : (
                    <form className="titlebar" onSubmit={rename}>
                      <input aria-label="Video name" value={draft} maxLength={120} autoFocus required
                        onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setDraft(null)} />
                      <button type="submit" className="ghost">Save</button>
                      <button type="button" className="ghost" onClick={() => setDraft(null)}>Cancel</button>
                    </form>
                  )}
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
                    <button className={`tape ${h.status}`} onClick={() => show(h)} disabled={h.id === job?.id}>
                      <span className="label">{h.title ?? "Untitled"}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </main>
      </div>
      <aside className="side" aria-hidden="true">
        <span className="selector" />
        <span className="knob small" />
        <span className="knob" />
        <span className="grille" />
        <span className="plate"><span className="badge">PB-3000</span><span className="led" /></span>
      </aside>
    </TV>
  );
}
