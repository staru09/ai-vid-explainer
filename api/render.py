"""Render scenes on the rough.js whiteboard (render/board.js) in headless Chromium and pipe JPEG frames into ffmpeg."""
import base64
import subprocess
from pathlib import Path

import cv2
import imageio_ffmpeg
import numpy as np
from playwright.sync_api import sync_playwright

W, H, FPS = 1280, 720, 24
PAGES = {"whiteboard": Path(__file__).parent / "render" / "board.html",
         "infographic": Path(__file__).parent / "render" / "info.html"}
TILE = 16  # image reveal tile; divides gpt-image's 1536x1024
OUTLINE = 90  # darker than this (every channel) is outline ink, traced first
PAINT = 235  # any channel below this is paint, swept in second


def tile_order(png):
    """Doodle reveal: outline tiles in nearest-neighbour order (traced like a pen), then paint tiles
    in a diagonal brush sweep. Returns (tiles, n_outline)."""
    img = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_COLOR)
    h, w = img.shape[0] // TILE * TILE, img.shape[1] // TILE * TILE
    cells = img[:h, :w].reshape(h // TILE, TILE, w // TILE, TILE, 3)
    dark = cells.max(axis=4).min(axis=(1, 3)) < OUTLINE
    paint = cells.min(axis=4).min(axis=(1, 3)) < PAINT
    outline = nn_walk([(int(x) * TILE, int(y) * TILE) for y, x in np.argwhere(dark)])
    brush = sorted(((int(x) * TILE, int(y) * TILE) for y, x in np.argwhere(paint)), key=lambda p: (p[0] + p[1], p[0]))
    return outline + brush, len(outline)


def nn_walk(tiles):
    if not tiles:
        return []
    # ponytail: greedy O(n²) nearest-neighbour, fine for a few thousand tiles
    pts = np.array(tiles, float)
    left = np.ones(len(pts), bool)
    i, out = 0, []
    for _ in range(len(pts)):
        left[i] = False
        out.append(tiles[i])
        if not left.any():
            break
        i = int(np.where(left, ((pts - pts[i]) ** 2).sum(1), np.inf).argmin())
    return out


def payload(heading, visual, beats, tail, pan):
    kind, data = visual
    scene = {"heading": heading, "beats": beats, "tail": tail, "pan": pan}
    if kind == "image":
        tiles, n_outline = tile_order(data)
        scene["image"] = {"src": "data:image/png;base64," + base64.b64encode(data).decode(),
                          "tiles": tiles, "outline": n_outline, "tile": TILE, "dark": OUTLINE}
    else:
        scene["elements"] = data
    return scene


def open_board(pw, look="whiteboard"):
    browser = pw.chromium.launch(args=["--allow-file-access-from-files"])  # lets the page load its local font
    page = browser.new_page(viewport={"width": W, "height": H})
    page.goto(PAGES[look].as_uri())
    return browser, page


def render_video(scenes, audio_path, out_path, progress=lambda i, n: None, look="whiteboard"):
    """scenes: list of (heading, visual, beat_seconds, tail_seconds); visual is ('board', elements) or ('image', png)."""
    cmd = [imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error",
           "-f", "image2pipe", "-c:v", "mjpeg", "-r", str(FPS), "-i", "-",
           "-i", str(audio_path), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(out_path)]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    written, t = 0, 0.0
    # ponytail: one browser page renders frames serially; shard scenes across pages if render time matters
    with sync_playwright() as pw:
        browser, page = open_board(pw, look)
        try:
            for i, (heading, visual, beats, tail) in enumerate(scenes):
                progress(i, len(scenes))
                t += sum(beats) + tail
                n = round(t * FPS) - written  # cumulative rounding keeps video locked to audio
                written += n
                page.evaluate("s => loadScene(s)", payload(heading, visual, beats, tail, pan=i < len(scenes) - 1))
                for f in range(n):
                    url = page.evaluate("t => drawAt(t)", f / FPS)
                    proc.stdin.write(base64.b64decode(url.split(",", 1)[1]))
        finally:
            proc.stdin.close()
            browser.close()
    if proc.wait():
        raise RuntimeError("ffmpeg failed")
