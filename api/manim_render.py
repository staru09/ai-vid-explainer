"""Manim style: the LLM writes one Manim scene per script scene; each renders in a locked-down Docker container,
then ffmpeg trims every scene to its exact frame count and lays the narration over the joined video."""
import json
import os
import subprocess
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import imageio_ffmpeg

IMAGE = "manimcommunity/manim:v0.22.1"
BASE = Path(__file__).parent / "manim"
FPS = 24
RENDER_TIMEOUT_S = 300
WORKERS = 3  # ponytail: a pool per job; add a global limit if many Manim jobs run at once
FALLBACK = "from base import *\n\n\nclass Main(Fallback):\n    pass\n"

CODE_SCHEMA = {"type": "object", "additionalProperties": False, "required": ["code"],
               "properties": {"code": {"type": "string"}}}

SYSTEM = """You write one scene of an explainer video as Manim Community v0.22 Python code, in the style of \
3Blue1Brown: dark background, clean shapes, colour with meaning, smooth motion. The scene is narrated by a voice; \
your animation must show exactly what each narration beat says, while it is said.

CONTRACT (the code runs as-is; break it and the scene fails)
- Start with `from base import *` (this also imports everything from manim). Import nothing else except numpy as np.
- Define exactly `class Main(Base):` with one method `def body(self):`. Helper functions are fine.
- The heading is already written at the top. Use the area below it: x in [-6.5, 6.5], y in [-3.6, 2.6].
- Animate ONLY through `self.beat(*animations)`. Call it exactly once per beat, in order. Never call self.play,
  self.wait or self.add. Each call's animations run during that beat's narration. For several steps inside one
  beat pass one Succession(...), LaggedStart(...) or AnimationGroup(...).
- No files, network, images, SVGs or sounds. Draw everything with Manim mobjects.

STYLE
- Text(...) for words (font_size 24-44). MathTex(...) only for real equations from the narration.
- Show, do not tell: diagrams, arrows, graphs (Axes, BarChart), matrices of squares, tokens in boxes, flows.
  At most one short caption on screen at a time.
- Use colours YELLOW, BLUE, TEAL, GREEN, ORANGE, RED, PURPLE with WHITE/GRAY_B text.
- Keep the frame uncluttered: FadeOut what the next beat no longer needs. Nothing overlaps or leaves the frame.
  Measure long rows with .arrange(...) and .scale_to_fit_width(...) when they may not fit.
- Only use numbers and claims stated in the narration. Label made-up example values as illustrative.

Return the complete Python file in `code`."""


def prompt(story, spec, code=None, error=None):
    beats = "\n".join(f"  beat {k}: ({d:.1f}s) {t}" for k, (d, t) in enumerate(zip(spec["beats"], spec["texts"])))
    p = f"""The whole video, for context:
{story}

Write scene {spec["index"] + 1}, heading "{spec["heading"]}". It has exactly {len(spec["beats"])} beats:
{beats}"""
    if error:
        p += f"""

Your previous code for this scene failed. Fix it and return the whole corrected file.
<code>
{code}
</code>
<error>
{error}
</error>"""
    return p


def docker_render(work, name):
    """Render work/scene.py; returns None or the error text."""
    cmd = ["docker", "run", "--rm", "--name", name, "--network", "none", "--read-only", "--tmpfs", "/tmp",
           "--memory", "2g", "--cpus", "2", "--pids-limit", "256", "-u", f"{os.getuid()}:{os.getgid()}",
           "-e", "HOME=/tmp", "-e", "PYTHONPATH=/pb", "-v", f"{work}:/manim", "-v", f"{BASE}:/pb:ro",
           IMAGE, "manim", "--resolution", "1280,720", "--frame_rate", str(FPS), "--disable_caching",
           "--progress_bar", "none", "--verbosity", "WARNING", "-o", "scene.mp4", "scene.py", "Main"]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=RENDER_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        subprocess.run(["docker", "kill", name], capture_output=True)
        return f"render timed out after {RENDER_TIMEOUT_S}s"
    return (r.stderr + r.stdout)[-3000:] if r.returncode or not list(work.glob("media/videos/**/scene.mp4")) else None


def scene_video(spec, story, ask, work, name):
    """LLM code -> render; one retry with the error; then narration cards. Returns (mp4 path, used fallback)."""
    work.mkdir(parents=True, exist_ok=True)
    (work / "spec.json").write_text(json.dumps(spec))
    code = error = None
    for attempt in range(2):
        try:
            code = ask(SYSTEM, prompt(story, spec, code, error), CODE_SCHEMA)["code"]
            compile(code, "scene.py", "exec")
        except SyntaxError as e:
            error = f"SyntaxError: {e}"
            continue
        except Exception as e:  # LLM call failed: no point asking it to fix anything
            print(f"{name}: code request failed: {e}")
            break
        (work / "scene.py").write_text(code)
        error = docker_render(work, f"{name}-{attempt}")
        if not error:
            return next(work.glob("media/videos/**/scene.mp4")), False
        print(f"{name} attempt {attempt + 1} failed:\n{error[-800:]}")
    (work / "scene.py").write_text(FALLBACK)
    if error := docker_render(work, f"{name}-fallback"):
        raise RuntimeError(f"scene {spec['index'] + 1} could not render, even as narration cards: {error[-300:]}")
    return next(work.glob("media/videos/**/scene.mp4")), True


def render_video(scenes, title, audio_path, out_path, ask, name, progress=lambda done, n: None):
    """scenes: list of (heading, beat texts, beat seconds, tail seconds), as in the whiteboard renderer.
    Returns the indexes of scenes that fell back to narration cards."""
    story = f"Title: {title}\n" + "\n".join(f"Scene {i + 1} \"{h}\": {' '.join(texts)}" for i, (h, texts, _, _) in enumerate(scenes))
    specs, frames, t = [], [], 0.0
    for i, (heading, texts, beats, tail) in enumerate(scenes):
        start = round(t * FPS)
        t += sum(beats) + tail
        n = round(t * FPS) - start  # cumulative rounding keeps the video locked to the audio
        frames.append(n)
        specs.append({"index": i, "heading": heading, "texts": texts, "beats": beats, "total": n / FPS})
    work = out_path.parent / "manim"
    results, done = {}, 0
    with ThreadPoolExecutor(WORKERS) as pool:
        futures = {pool.submit(scene_video, s, story, ask, work / f"scene_{s['index']:02}", f"{name}-{s['index']}"): s["index"]
                   for s in specs}
        progress(0, len(specs))
        for f in as_completed(futures):
            results[futures[f]] = f.result()
            done += 1
            progress(done, len(specs))
    inputs, graph = [], []
    for i, n in enumerate(frames):
        inputs += ["-i", str(results[i][0])]
        graph.append(f"[{i}:v]fps={FPS},tpad=stop_mode=clone:stop_duration=5,trim=end_frame={n},setpts=PTS-STARTPTS[v{i}]")
    graph.append("".join(f"[v{i}]" for i in range(len(frames))) + f"concat=n={len(frames)}:v=1:a=0[v]")
    cmd = [imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error", *inputs, "-i", str(audio_path),
           "-filter_complex", ";".join(graph), "-map", "[v]", "-map", f"{len(frames)}:a",
           "-r", str(FPS), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(out_path)]
    if subprocess.run(cmd).returncode:
        raise RuntimeError("ffmpeg failed")
    return [i for i in range(len(frames)) if results[i][1]]
