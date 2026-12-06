"""Offline self-check: uv run python test_pipeline.py [out.mp4] (no API keys needed)."""
import sys
import tempfile
import wave
from pathlib import Path

import cv2
import numpy as np
from playwright.sync_api import sync_playwright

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
assert pipeline.budget(1) == (150, 3) and pipeline.budget(5) == (750, 15)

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

# end-to-end render through bundled ffmpeg, then check the board is actually colourful
with tempfile.TemporaryDirectory() as d:
    wav = Path(d) / "a.wav"
    with wave.open(str(wav), "wb") as wf:
        wf.setparams((1, 2, 24000, 0, "NONE", ""))
        wf.writeframes(b"\0" * 2 * 24000 * 12)
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(d) / "v.mp4"
    render.render_video([("Sam meets the model", ("board", ELEMENTS), BEATS, 0.7),
                         ("A doodle", ("image", png), [2.0, 2.0], 0.7)], wav, out)
    assert out.stat().st_size > 10_000
    cap = cv2.VideoCapture(str(out))
    cap.set(cv2.CAP_PROP_POS_FRAMES, int(6.2 * render.FPS))  # scene 1 fully drawn, before the pan
    ok, img = cap.read()
    cap.release()  # Windows can't delete the temp dir while the file is open
    sat = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)[..., 1]
    assert ok and (sat > 80).mean() > 0.01, "expected coloured fills on the board"
print("ok")
