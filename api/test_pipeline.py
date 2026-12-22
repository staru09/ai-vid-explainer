"""Offline self-check: uv run python test_pipeline.py [out.mp4] (no API keys needed)."""
import subprocess
import sys
import tempfile
import wave
from pathlib import Path

import cv2
import numpy as np
from playwright.sync_api import sync_playwright

import manim_render
import pipeline
import render

E = dict(beat=0, x=0, y=0, w=0, h=0, x2=0, y2=0, d="", icon="", text="", size=0, color="black", fill="none", fill_style="hachure")
ELEMENTS = [
    {**E, "type": "icon", "icon": "user", "x": 40, "y": 180, "w": 140, "h": 140, "fill": "yellow"},
    {**E, "type": "text", "text": "Sam", "x": 110, "y": 360, "size": 36},
    {**E, "type": "arrow", "beat": 1, "x": 200, "y": 250, "x2": 380, "y2": 250, "color": "blue"},
    {**E, "type": "rect", "beat": 1, "x": 400, "y": 170, "w": 220, "h": 160, "fill": "blue", "fill_style": "cross-hatch"},
    {**E, "type": "text", "beat": 1, "text": "Model", "x": 510, "y": 250, "size": 40},
    {**E, "type": "icon", "beat": 2, "icon": "chart-line", "x": 700, "y": 160, "w": 170, "h": 170, "color": "green", "fill": "green"},
    {**E, "type": "path", "beat": 2, "d": "M 690 400 Q 790 330 900 400", "color": "red"},
    {**E, "type": "ellipse", "beat": 2, "x": 660, "y": 370, "w": 260, "h": 90, "fill": "red", "fill_style": "solid"},
    {**E, "type": "icon", "beat": 2, "icon": "no-such-icon", "x": 0, "y": 0, "w": 50, "h": 50},
]
BEATS = [2.0, 2.0, 2.0]

# url normalisation + length budget
assert pipeline.pdf_url("https://arxiv.org/abs/1706.03762") == "https://arxiv.org/pdf/1706.03762"
assert pipeline.pdf_url("https://arxiv.org/abs/1706.03762v7") == "https://arxiv.org/pdf/1706.03762v7"
assert pipeline.pdf_url("https://arxiv.org/pdf/1706.03762.pdf") == "https://arxiv.org/pdf/1706.03762"
assert pipeline.pdf_url("https://x.org/a.pdf") == "https://x.org/a.pdf"
assert pipeline.budget(15) == (38, 1) and pipeline.budget(30) == (75, 2)
assert pipeline.budget(90) == (75, 2)  # longer requests clamp to 30s

PAPER = """Title of a paper
Abstract
We propose a small model.
1 Introduction
The problem is that search is slow.
2 Related Work
Earlier systems used giant indexes.
3 Method
We hash each document into buckets.
4 Results
Accuracy reached 92 percent.
5 Conclusion
This should be dropped.
References
[1] Someone et al.
Appendix
Secret appendix text.
"""
kept = pipeline.keep_sections(PAPER)
assert "search is slow" in kept and "giant indexes" in kept
assert "hash each document" in kept and "92 percent" in kept
assert "should be dropped" not in kept and "Secret appendix" not in kept and "[1] Someone" not in kept
assert "explainer" in pipeline.prompt("plain doc", 30, images=False)

# rename: PATCH /jobs/{id} trims and stores the title, rejects blanks and unknown ids (on a throwaway database)
with tempfile.TemporaryDirectory() as d:
    real_db, pipeline.DB = pipeline.DB, Path(d) / "jobs.db"
    from fastapi.testclient import TestClient
    import main
    api = TestClient(main.app)
    pipeline.create_job("j1", "https://x.org/a.pdf", 30, "openai")
    assert api.get("/jobs/j1").json()["seconds"] == 30
    assert api.patch("/jobs/j1", json={"title": "  My video  "}).json()["title"] == "My video"
    assert api.get("/jobs/j1").json()["title"] == "My video"
    assert api.patch("/jobs/j1", json={"title": "   "}).status_code == 422
    assert api.patch("/jobs/nope", json={"title": "x"}).status_code == 404
    pipeline.DB = real_db

from pydantic import ValidationError
from main import JobIn
try:
    JobIn(url="https://arxiv.org/abs/1706.03762", seconds=45, llm="openai")
    raise AssertionError("videos longer than 30s must be rejected")
except ValidationError:
    pass
assert JobIn(url="https://arxiv.org/abs/1706.03762", seconds=30, llm="openai", style="infographic").style == "infographic"

# image reveal: colourful doodle -> every inked tile, in a walk that starts on ink
doodle = np.full((320, 480, 3), 255, np.uint8)
cv2.circle(doodle, (240, 160), 100, (40, 40, 220), -1)
cv2.circle(doodle, (240, 160), 100, (20, 20, 20), 6)
png = cv2.imencode(".png", doodle)[1].tobytes()
tiles, n_outline = render.tile_order(png)
assert 20 < n_outline < len(tiles) - 100, "outline pass first, then the paint pass"
assert len(set(tiles[:n_outline])) == n_outline and len(set(tiles[n_outline:])) == len(tiles) - n_outline

with sync_playwright() as pw:
    browser, page = render.open_board(pw)
    missing = page.evaluate("names => names.filter(n => !lucide.icons[pascal(n)])", pipeline.ICONS)
    assert not missing, missing
    assert page.evaluate("document.fonts.load('40px Hand').then(f => f.length)"), "handwriting font loads"

    def frame(elements, t):
        page.evaluate("s => loadScene(s)", render.payload("Sync check", ("board", elements), BEATS, 0.7, True))
        return page.evaluate("t => drawAt(t)", t)

    # beat sync: beat 0 finishes drawing at 85% of its 2s, then the board is still (pen lifted) until beat 1
    assert frame(ELEMENTS, 1.75) == frame(ELEMENTS, 1.99), "drawing or pen still moving after beat 0 finished"
    assert frame(ELEMENTS, 1.99) != frame(ELEMENTS, 2.3), "beat 1 drew nothing once its audio started"
    assert frame(ELEMENTS, 5.75) == frame(ELEMENTS, 5.95), "board should hold before the pan"
    browser.close()

# infographic: dark canvas, bars grow, headline numbers count up
INFO = [
    {**E, "type": "text", "text": "92", "x": 180, "y": 160, "size": 72, "color": "blue"},
    {**E, "type": "rect", "beat": 1, "x": 360, "y": 180, "w": 80, "h": 220, "fill": "blue", "color": "blue"},
    {**E, "type": "text", "beat": 1, "text": "New", "x": 400, "y": 430, "size": 28, "color": "gray"},
    {**E, "type": "icon", "beat": 2, "icon": "chart-column", "x": 620, "y": 200, "w": 140, "h": 140, "color": "green", "fill": "green"},
]
with sync_playwright() as pw:
    browser, page = render.open_board(pw, "infographic")
    page.evaluate("s => loadScene(s)", render.payload("Result", ("board", INFO), BEATS, 0.7, False))
    early = page.evaluate("t => drawAt(t)", 0.4)
    late = page.evaluate("t => drawAt(t)", 5.5)
    assert early != late, "infographic should keep building across beats"
    browser.close()

# end-to-end render through bundled ffmpeg, then check the board is actually colourful
with tempfile.TemporaryDirectory() as d:
    wav = Path(d) / "a.wav"
    with wave.open(str(wav), "wb") as wf:
        wf.setparams((1, 2, 24000, 0, "NONE", ""))
        wf.writeframes(b"\0" * 2 * 24000 * 12)
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(d) / "v.mp4"
    render.render_video([("Sam meets the model", ("board", ELEMENTS), BEATS, 0.7),
                         ("A doodle", ("image", png), [2.0, 2.0], 0.7)], wav, out)
    info_out = Path(d) / "info.mp4"
    render.render_video([("Result", ("board", INFO), BEATS, 0.4)], wav, info_out, look="infographic")
    assert info_out.stat().st_size > 5_000
    assert out.stat().st_size > 10_000
    cap = cv2.VideoCapture(str(out))
    cap.set(cv2.CAP_PROP_POS_FRAMES, int(6.2 * render.FPS))  # scene 1 fully drawn, before the pan
    ok, img = cap.read()
    cap.release()  # Windows can't delete the temp dir while the file is open
    sat = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)[..., 1]
    assert ok and (sat > 80).mean() > 0.01, "expected coloured fills on the board"

# manim style: LLM code renders in the sandbox, a scene that overruns gets one retry with its error, then falls back
# to narration cards, and the joined video is frame-exact against the audio (skipped without Docker + image)
if subprocess.run(["docker", "image", "inspect", manim_render.IMAGE], capture_output=True).returncode == 0:
    GOOD = "from base import *\n\nclass Main(Base):\n    def body(self):\n        c = Circle(color=BLUE)\n" \
           "        self.beat(Create(c))\n        self.beat(c.animate.shift(RIGHT * 2))\n"
    BAD = "from base import *\n\nclass Main(Base):\n    def body(self):\n        self.play(Wait(run_time=9))\n"
    asks = []

    def fake_ask(system, user, schema):
        asks.append(user)
        return {"code": GOOD if 'heading "Good"' in user else BAD}

    with tempfile.TemporaryDirectory() as d:
        wav = Path(d) / "a.wav"
        with wave.open(str(wav), "wb") as wf:
            wf.setparams((1, 2, 24000, 0, "NONE", ""))
            wf.writeframes(b"\0" * 2 * int(24000 * 5.4))
        out = Path(d) / "m.mp4"
        cards = manim_render.render_video([("Good", ["one", "two"], [1.0, 1.0], 0.7), ("Bad", ["three", "four"], [1.0, 1.0], 0.7)],
                                          "Test", wav, out, fake_ask, "pb-selfcheck")
        assert cards == [1], cards
        assert any("longer than its narration" in a for a in asks), "the retry must carry the render error"
        cap, n = cv2.VideoCapture(str(out)), 0
        while cap.read()[0]:
            n += 1
        cap.release()
        assert n == round(5.4 * manim_render.FPS), f"video must match the audio frame for frame, got {n}"
else:
    print(f"skipped manim check: docker image {manim_render.IMAGE} not available")
print("ok")
