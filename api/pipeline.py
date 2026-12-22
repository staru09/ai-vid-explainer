"""Paper URL -> script (LLM) -> voice (smallest.ai) -> visuals -> whiteboard MP4. Job state lives in SQLite."""
import base64
import io
import json
import os
import re
import sqlite3
import time
import traceback
import wave
from contextlib import contextmanager
from pathlib import Path

import httpx
from dotenv import load_dotenv
from pypdf import PdfReader

import manim_render
import render

ROOT = Path(__file__).parent.parent
load_dotenv(ROOT / ".env")
OUT = ROOT / "output"
DB = Path(__file__).parent / "jobs.db"

ANTHROPIC_MODEL = "claude-opus-5-5"
OPENAI_MODEL = "gpt-5.5"
IMAGE_MODEL = "gpt-image-1"
TTS_URL = "https://api.smallest.ai/waves/v1/tts"
TTS_MODEL, VOICE = "lightning_v3.1", "magnus"
MAX_PDF_BYTES = 30 * 1024 * 1024
MAX_PAPER_CHARS = 100_000  # ponytail: cap raw extract; keep_sections then drops everything but the core parts
MAX_SECTION_CHARS = 24_000  # enough for intro + related work + method + results
WPM = 150
BEAT_GAP_S = 0.15  # breath between beats of a scene
SCENE_GAP_S = 0.7  # silence after each scene, covers the camera pan

# ---------- jobs (sqlite) ----------

@contextmanager
def db():
    c = sqlite3.connect(DB)
    c.row_factory = sqlite3.Row
    try:
        yield c
        c.commit()
    finally:
        c.close()


def init_db():
    with db() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, created_at REAL, url TEXT, minutes INT,
                     llm TEXT, status TEXT, step TEXT, progress REAL, title TEXT, error TEXT, style TEXT DEFAULT 'whiteboard')""")
        try:
            c.execute("ALTER TABLE jobs ADD COLUMN style TEXT DEFAULT 'whiteboard'")  # databases from before styles
        except sqlite3.OperationalError:
            pass
        try:
            c.execute("ALTER TABLE jobs ADD COLUMN seconds INT")
        except sqlite3.OperationalError:
            pass
        c.execute("UPDATE jobs SET seconds=minutes*60 WHERE seconds IS NULL AND minutes IS NOT NULL")
        c.execute("UPDATE jobs SET status='error', error='interrupted (server restarted)' WHERE status IN ('queued','running')")


def create_job(job_id, url, seconds, llm, style="whiteboard"):
    with db() as c:
        c.execute("INSERT INTO jobs (id, created_at, url, minutes, seconds, llm, status, step, progress, style) "
                  "VALUES (?,?,?,?,?,?,'queued','Queued',0,?)",
                  (job_id, time.time(), url, max(1, round(seconds / 60)), seconds, llm, style))


def update_job(job_id, **fields):
    with db() as c:  # field names come from code, never from users
        c.execute(f"UPDATE jobs SET {', '.join(f'{k}=?' for k in fields)} WHERE id=?", (*fields.values(), job_id))


def get_job(job_id):
    with db() as c:
        row = c.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
    return dict(row) if row else None


def list_jobs():
    with db() as c:
        return [dict(r) for r in c.execute("SELECT * FROM jobs ORDER BY created_at DESC")]

# ---------- paper ----------

def pdf_url(url):
    m = re.match(r"https?://(?:www\.|export\.)?arxiv\.org/(?:abs|pdf)/([^?#]+?)(?:\.pdf)?/?(?:[?#].*)?$", url)
    return f"https://arxiv.org/pdf/{m[1]}" if m else url


def fetch_pdf(url):
    buf = bytearray()
    with httpx.stream("GET", url, follow_redirects=True, timeout=60) as r:
        r.raise_for_status()
        for chunk in r.iter_bytes():
            buf += chunk
            if len(buf) > MAX_PDF_BYTES:
                raise ValueError("PDF is larger than 30 MB")
    if not buf.startswith(b"%PDF"):
        raise ValueError("That link did not return a PDF")
    return bytes(buf)


def extract(pdf):
    parts = []
    for page in PdfReader(io.BytesIO(pdf)).pages:
        text = page.extract_text() or ""
        parts.append(text)
        if re.search(r"(?im)^\s*(references|bibliography)\s*$", text):
            break  # skip appendices after the reference list
        if sum(len(p) for p in parts) >= MAX_PAPER_CHARS:
            break
    return "\n".join(parts)[:MAX_PAPER_CHARS]


HEADING = re.compile(
    r"^\s*(?:\d+(?:\.\d+)*\.?\s+|appendix\s+[a-z0-9]+[:.\s]+)?"
    r"(abstract|introduction|related work|related works|background|prior work|literature review|"
    r"method|methods|methodology|approach|our approach|model|architecture|proposed method|"
    r"results|experiments|experimental results|evaluation|findings|"
    r"discussion|conclusion|conclusions|references|bibliography|acknowledgements?|appendix)\s*:?\s*$",
    re.I,
)
KEEP_HEADING = re.compile(
    r"abstract|introduction|related work|related works|background|prior work|literature review|"
    r"method|methods|methodology|approach|our approach|model|architecture|proposed method|"
    r"results|experiments|experimental results|evaluation|findings",
    re.I,
)


def keep_sections(text):
    """Keep abstract plus introduction, related work, methodology and results. Drop the rest."""
    lines = text.splitlines()
    blocks, current, buf = [], "preamble", []
    for line in lines:
        m = HEADING.match(line)
        if m:
            blocks.append((current, "\n".join(buf).strip()))
            current, buf = m.group(1).lower(), [line]
        else:
            buf.append(line)
    blocks.append((current, "\n".join(buf).strip()))
    kept = [body for name, body in blocks if body and (name == "preamble" or KEEP_HEADING.fullmatch(name))]
    # preamble is title/authors; keep it short
    if kept and blocks and blocks[0][0] == "preamble":
        kept[0] = "\n".join(kept[0].splitlines()[:12])
    out = "\n\n".join(kept).strip()
    if not any(KEEP_HEADING.fullmatch(name) for name, body in blocks if body):
        out = text[:MAX_SECTION_CHARS]  # ponytail: headings missing or PDF text ran together
    return out[:MAX_SECTION_CHARS]

# ---------- script ----------

def budget(seconds):
    """(total narration words, number of scenes) for a target length of at most 30s."""
    seconds = min(30, max(15, int(seconds)))
    words = max(20, round(WPM * seconds / 60))
    return words, 1 if seconds < 20 else 2


INKS = ["black", "red", "blue", "green", "orange", "purple", "gray"]
FILLS = ["none", "red", "blue", "green", "yellow", "orange", "purple", "gray"]
# Lucide icon names the LLM may use (all checked against render/lucide.js by test_pipeline.py)
ICONS = """user users baby brain brain-circuit cpu server database cloud hard-drive laptop monitor smartphone tv
gamepad-2 film clapperboard popcorn music headphones camera image file-text files book-open notebook-pen newspaper
mail message-circle messages-square search eye glasses lightbulb sparkles zap rocket target flag trophy medal star
heart thumbs-up thumbs-down smile frown clock timer hourglass calendar gauge chart-line chart-column chart-pie
trending-up trending-down scale calculator sigma percent hash binary code terminal bug settings wrench hammer puzzle
layers layout-grid list list-ordered table filter shuffle repeat refresh-cw recycle git-branch git-merge network
share-2 link workflow route map map-pin globe compass house building-2 factory store shopping-cart credit-card
dollar-sign coins wallet piggy-bank briefcase graduation-cap school flask-conical microscope atom dna pill
stethoscope activity leaf tree-pine sun moon droplet flame wind car truck plane ship bike lock unlock key shield
shield-check fingerprint check x circle-check circle-x circle-alert triangle-alert circle-help info plus minus
scissors pencil eraser palette box package archive inbox send download upload wifi battery plug power magnet bot
ghost crown gift dice-5 ruler fish bird cat dog apple pizza coffee""".split()

NUM = {"type": "number"}
ELEMENT = {
    "type": "object", "additionalProperties": False,
    "required": ["type", "beat", "x", "y", "w", "h", "x2", "y2", "d", "icon", "text", "size", "color", "fill", "fill_style"],
    "properties": {
        "type": {"type": "string", "enum": ["icon", "rect", "ellipse", "line", "arrow", "path", "text"]},
        "beat": {"type": "integer"},
        "x": NUM, "y": NUM, "w": NUM, "h": NUM, "x2": NUM, "y2": NUM,
        "d": {"type": "string"},
        "icon": {"type": "string"},
        "text": {"type": "string"},
        "size": NUM,
        "color": {"type": "string", "enum": INKS},
        "fill": {"type": "string", "enum": FILLS},
        "fill_style": {"type": "string", "enum": ["hachure", "solid", "cross-hatch", "zigzag"]},
    },
}
SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["title", "scenes"],
    "properties": {
        "title": {"type": "string"},
        "scenes": {"type": "array", "items": {
            "type": "object", "additionalProperties": False,
            "required": ["heading", "beats", "kind", "elements", "image_prompt"],
            "properties": {
                "heading": {"type": "string"},
                "beats": {"type": "array", "items": {"type": "string"}},
                "kind": {"type": "string", "enum": ["board", "image"]},
                "elements": {"type": "array", "items": ELEMENT},
                "image_prompt": {"type": "string"},
            }}},
    },
}

SYSTEM = """You write and illustrate whiteboard explainer videos about research papers, in the style of \
Minute Physics or RSA Animate: one clear story, told simply, drawn live on a whiteboard while it is narrated.

AUDIENCE: curious, smart non-experts who have never read the paper.

STORY
- Scene 1 hooks with the problem in everyday terms and why it matters, then states the paper's big idea in one plain sentence.
- Middle scenes: the key insight, then how it works. One idea per scene, each building on the last.
  Pick one concrete running example or analogy and keep coming back to it.
- One scene shows the evidence: the headline result with one or two real numbers from the paper, said simply.
- The last scene gives the takeaway: what changes because of this work.
- Be faithful to the paper. Never invent results, numbers or claims.

NARRATION (spoken aloud by a text-to-speech voice)
- Warm and conversational, using "you" and "we". Short sentences, mostly under 18 words.
- Explain every technical term the moment you use it, or avoid it. Spell out acronyms the first time.
- Never list more than three things. No markdown, citations, equations, symbols or parentheses.
- Each scene's narration is split into 2-4 beats of one or two sentences. The drawing is synced to beats:
  whatever a beat talks about is drawn while that beat is spoken.

VISUALS (one per scene, showing exactly what the narration says)
kind "board" is the default: a colourful hand-drawn whiteboard sketch, built from elements on a 1000 x 560
canvas (origin top-left; the heading is written separately above it, so use the whole canvas).
Every element has every field; use 0, "" or "none" for fields its type does not use.
- icon: a hand-drawn pictogram, name from the ICONS list, inside the square x, y, w, h (w = h, 80-170).
  Give key icons a fill colour so they sit on a coloured scribbled blob.
- rect / ellipse: box x, y, w, h. Give important ones a pastel fill.
- line / arrow: from x, y to x2, y2. Arrows show flow and cause.
- path: SVG path data in d (absolute coords on the canvas) for curves, chart lines, brackets, circling, underlines.
- text: a 1-4 word label centred at x, y with font size 26-48.
color is the ink: black for most outlines and labels, plus red, blue, green, orange or purple for emphasis.
fill is a pastel fill for rect, ellipse and icon. fill_style: hachure (sketchy diagonal strokes, the default),
cross-hatch, zigzag or solid (sparingly, for a highlight).
Make it vivid and visual: 3-4 colours per scene, coloured fills on the key shapes, an icon for every concrete
thing (people, data, models, money, time, results), arrows for flow, short labels. 12-30 elements.
beat is the 0-based beat during which the element is drawn. Elements draw in array order, so put each shape
right before its label. Lay the scene out so it builds left to right or top to bottom as the beats progress.
Keep elements from overlapping, labels next to or inside their shapes, and nothing tiny.
Set image_prompt to "".
kind "image" is for a scene where a real-world metaphor beats a diagram. image_prompt describes one simple,
concrete scene to doodle, with no text or labels. Set elements to [].

ICONS: """ + ", ".join(ICONS) + """

Headings are at most 5 words. The title names the paper's idea in plain words."""

INFO_SYSTEM = """You write a 15-30 second animated infographic about a research paper: a few big numbers, bars and icons \
that build while a narrator speaks. One clear story, faithful to the paper, never invent results.

AUDIENCE: curious non-experts. Short sentences, under 16 words. No markdown, citations, equations or parentheses.

STORY
- Scene 1: the problem and the paper's big idea, with one real number if the paper has one.
- Scene 2 (if asked): the headline result as a comparison or chart, then the takeaway.

NARRATION: 2 beats per scene. Each beat is one sentence. The visual for that beat appears while it is spoken.

VISUALS: kind must be "board". Lay elements on a 1000 x 560 canvas. Every element has every field; use 0, "" or "none" \
for unused fields. Prefer:
- text with size 56-88 for a headline number such as 92 or 3.4x (the renderer counts it up)
- rect with a fill, used as a bar: taller h means a larger value, label under it with a short text
- icon for the concrete thing, 90-140 px, optional fill
- arrow between two bars or steps
- at most 10 elements per scene, 3 colours, nothing overlapping
Set image_prompt to "". Headings at most 4 words.

ICONS: """ + ", ".join(ICONS) + """

The title names the paper's idea in plain words."""


def prompt(text, seconds, images=True):
    words, n = budget(seconds)
    images = (f"Use kind \"image\" for at most {n // 4} scenes; all others are board."
              if images and os.getenv("OPENAI_API_KEY") else "Use only kind \"board\".")
    return f"""Write exactly {n} scenes with about {words} words of narration in total (about {words // n} per scene).
The video is {seconds} seconds. Keep it tight.
{images}
Base the video only on this explainer document. Do not add claims that are not in it.

<explainer>
{text}
</explainer>"""


def ask(llm, system, user, schema):
    """One structured-output call: returns the JSON object that matches schema."""
    if llm == "anthropic":
        from anthropic import Anthropic
        # adaptive thinking is always on for this model; streaming because the output is long
        with Anthropic().beta.messages.stream(
                model=ANTHROPIC_MODEL, max_tokens=64000, system=system,
                messages=[{"role": "user", "content": user}],
                output_config={"effort": "high", "format": {"type": "json_schema", "schema": schema}},
                betas=["server-side-fallback-2026-07-01"], fallbacks="default") as stream:
            msg = stream.get_final_message()
        if msg.stop_reason != "end_turn":
            raise RuntimeError(f"Claude stopped early: {msg.stop_reason}")
        return json.loads(next(b.text for b in msg.content if b.type == "text"))
    from openai import OpenAI
    r = OpenAI().chat.completions.create(
        model=OPENAI_MODEL, messages=[{"role": "system", "content": system}, {"role": "user", "content": user}],
        response_format={"type": "json_schema", "json_schema": {"name": "out", "strict": True, "schema": schema}})
    return json.loads(r.choices[0].message.content)


def script(text, seconds, llm, style="whiteboard"):
    if style == "infographic":
        return ask(llm, INFO_SYSTEM, prompt(text, seconds, images=False), SCHEMA)
    return ask(llm, SYSTEM, prompt(text, seconds, images=style == "whiteboard"), SCHEMA)


EXPLAIN_SYSTEM = """You explain a research paper to a smart reader who is not a specialist.
Use only the provided sections: abstract, introduction, related work, methodology and results.
Write about two pages, around 1000 words, in very simple language.
- Short sentences. Everyday words. Explain every technical term the first time you use it.
- Cover, in order: the problem, what earlier work did, how this method works, and the main results with real numbers from the text.
- Be faithful. Never invent results, numbers or claims. If a section is missing, say so in one sentence and continue.
- No markdown headings beyond a title line, no citations, no equations, no bullet lists of more than three items.
Return only the explainer document."""


def ask_text(llm, system, user):
    """One plain-text completion."""
    if llm == "anthropic":
        from anthropic import Anthropic
        with Anthropic().messages.stream(
                model=ANTHROPIC_MODEL, max_tokens=4000, system=system,
                messages=[{"role": "user", "content": user}]) as stream:
            msg = stream.get_final_message()
        if msg.stop_reason != "end_turn":
            raise RuntimeError(f"Claude stopped early: {msg.stop_reason}")
        return next(b.text for b in msg.content if b.type == "text")
    from openai import OpenAI
    r = OpenAI().chat.completions.create(
        model=OPENAI_MODEL, messages=[{"role": "system", "content": system}, {"role": "user", "content": user}])
    return r.choices[0].message.content


def explain(sections, llm):
    doc = ask_text(llm, EXPLAIN_SYSTEM, f"Write the two-page explainer from these paper sections.\n\n{sections}")
    if len(doc.strip()) < 400:
        raise ValueError("Explainer document was too short")
    return doc.strip()

# ---------- voice + visuals ----------

def tts(text, path):
    r = httpx.post(TTS_URL, timeout=120,
                   headers={"Authorization": f"Bearer {os.environ['SMALLEST_API_KEY']}", "Accept": "audio/wav"},
                   json={"text": text, "voice_id": VOICE, "model": TTS_MODEL, "sample_rate": 24000,
                         "speed": 1.0, "language": "en", "output_format": "wav"})
    r.raise_for_status()
    path.write_bytes(r.content)


def wav_seconds(path):
    with wave.open(str(path)) as w:
        return w.getnframes() / w.getframerate()


def concat_wavs(clips, out):
    """clips: [(wav path, seconds of silence after it)]."""
    with wave.open(str(out), "wb") as w:
        for i, (p, gap) in enumerate(clips):
            with wave.open(str(p)) as r:
                if i == 0:
                    w.setparams(r.getparams())
                w.writeframes(r.readframes(r.getnframes()))
                w.writeframes(b"\0" * int(gap * r.getframerate()) * r.getsampwidth() * r.getnchannels())


def image(prompt_text):
    from openai import OpenAI
    r = OpenAI().images.generate(model=IMAGE_MODEL, size="1536x1024", quality="medium",
                                 prompt=prompt_text + ". Hand-drawn whiteboard marker doodle: bold black outlines, flat bright "
                                        "marker colours, pure white background, no text, no shading.")
    return base64.b64decode(r.data[0].b64_json)

# ---------- job ----------

def run(job_id, url, seconds, llm, style="whiteboard"):
    out = OUT / job_id
    out.mkdir(parents=True, exist_ok=True)
    try:
        update_job(job_id, status="running", step="Fetching paper", progress=0.02)
        text = extract(fetch_pdf(pdf_url(url)))
        if len(text.strip()) < 500:
            raise ValueError("Could not extract text from this PDF (scanned?)")
        update_job(job_id, step="Reading key sections", progress=0.05)
        sections = keep_sections(text)
        (out / "sections.txt").write_text(sections, encoding="utf-8")
        update_job(job_id, step="Writing explainer", progress=0.08)
        explainer = explain(sections, llm)
        (out / "explainer.md").write_text(explainer, encoding="utf-8")
        update_job(job_id, step="Writing script", progress=0.12)
        s = script(explainer, seconds, llm, style)
        update_job(job_id, title=s["title"])
        (out / "script.json").write_text(json.dumps(s, indent=2))
        scenes, clips, n = [], [], len(s["scenes"])
        for i, sc in enumerate(s["scenes"]):
            update_job(job_id, step=f"Voicing + sketching scene {i + 1}/{n}", progress=0.15 + 0.45 * i / n)
            beats = [b for b in sc["beats"] if b.strip()] or [sc["heading"]]
            durs = []
            for k, text_k in enumerate(beats):
                wav = out / f"scene_{i:02}_{k}.wav"
                tts(text_k, wav)
                gap = SCENE_GAP_S if k == len(beats) - 1 else BEAT_GAP_S
                clips.append((wav, gap))
                durs.append(wav_seconds(wav) + gap)
            if style == "manim":
                visual = beats
            elif style != "infographic" and sc["kind"] == "image" and sc["image_prompt"] and os.getenv("OPENAI_API_KEY"):
                visual = ("image", image(sc["image_prompt"]))
            else:
                visual = ("board", sc["elements"])
            # the scene gap is the tail: pan happens in silence
            scenes.append((sc["heading"], visual, durs[:-1] + [durs[-1] - SCENE_GAP_S], SCENE_GAP_S))
        concat_wavs(clips, out / "audio.wav")
        if style == "manim":
            cards = manim_render.render_video(
                scenes, s["title"], out / "audio.wav", out / "video.mp4", lambda *a: ask(llm, *a), f"pb-{job_id}",
                progress=lambda i, k: update_job(job_id, step=f"Coding + rendering Manim scenes {i}/{k}", progress=0.6 + 0.4 * i / k))
            if cards:
                print(f"{job_id}: scenes {[i + 1 for i in cards]} fell back to narration cards")
        else:
            look = "infographic" if style == "infographic" else "whiteboard"
            render.render_video(scenes, out / "audio.wav", out / "video.mp4", look=look, progress=lambda i, k: update_job(
                job_id, step=f"Rendering scene {i + 1}/{k}", progress=0.6 + 0.4 * i / k))
        update_job(job_id, status="done", step="Done", progress=1.0)
    except Exception as e:
        traceback.print_exc()
        update_job(job_id, status="error", step="Failed", error=str(e)[:500])
