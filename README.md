# Paper → Board

Paste an arXiv / PDF link, pick a length up to 30 seconds, get a short explainer MP4 voiced by smallest.ai.

```
cp .env.example .env            # fill in keys

cd api
uv sync
uv run playwright install chromium  # headless browser the renderer draws in
uv run python test_pipeline.py  # offline self-check
uv run uvicorn main:app --port 8000

cd web                          # second terminal
npm install
npm run dev                     # http://localhost:3000
```

- Pipeline: `api/pipeline.py` (fetch → keep intro/related work/method/results → 2-page plain explainer → LLM script from that doc → smallest.ai TTS per beat → visuals → render). Each job writes `output/<job id>/explainer.md`.
- Renderer: `api/render.py` drives `api/render/board.js` in headless Chromium — [rough.js](https://roughjs.com/) hand-drawn
  strokes and colored hachure fills, [Lucide](https://lucide.dev/) icons, Caveat handwriting — and pipes frames into ffmpeg.
- Manim style (pick "Style → Manim" on the page): the LLM writes one Manim scene per script scene
  (`api/manim_render.py`, base class `api/manim/base.py`), each rendered in Docker with no network, a read-only
  filesystem and CPU/memory/time limits. A failed scene gets one retry with its error, then falls back to narration
  cards. Needs Docker and `docker pull manimcommunity/manim:v0.22.1`.
- Infographic style (pick "Style → Animated infographic"): same Chromium renderer as the whiteboard, with clean bars,
  counting numbers and icons (`api/render/info.js`). No image generation and no Docker, so it stays on the fast path.
- Jobs/history: `api/jobs.db` (SQLite). Videos: `output/<job id>/video.mp4`.
- Backend on another port: `API_URL=http://localhost:8010 npm run dev`.
