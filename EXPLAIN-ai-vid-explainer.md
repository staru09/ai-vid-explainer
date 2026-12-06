<!-- code-explainer -->
# Paper → Board: how it works

**Code:** whole repository (`api/`, `web/`) · **Language:** Python, JavaScript, TypeScript (React) · **Written:** 2026-12-06

## Summary
Paper → Board makes a whiteboard explainer video from a research paper. The user gives a link to an arXiv page or a PDF, a length from 1 to 5 minutes, and a language model. The server writes a script with the model, makes a voice for the script, and draws hand-drawn sketches in time with the voice. The result is an MP4 file at 1280 × 720 pixels and 24 frames per second.

This explanation starts at the two entry points: the web page `web/app/page.tsx` and the API `api/main.py`.

## Inputs and outputs
- **Inputs:**
  - A paper URL (arXiv `abs` or `pdf` link, or a direct PDF link).
  - A length in minutes (1 to 5).
  - A language model: `anthropic` (Claude, model `claude-opus-5-5`) or `openai` (model `gpt-5.5`).
  - API keys in `.env` at the repository root: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `SMALLEST_API_KEY`.
- **Outputs:** For each job, the folder `output/<job id>/` contains these files:
  - `script.json`: the script that the model wrote.
  - `scene_<NN>_<k>.wav`: one audio clip for each beat.
  - `audio.wav`: all clips in one file.
  - `video.mp4`: the final video.
- **Side effects:**
  - The API writes job rows to the SQLite file `api/jobs.db`.
  - The API sends requests to the paper host, to the language model service, to smallest.ai (voice), and to OpenAI (images, optional).
  - The renderer starts a headless Chromium browser and an `ffmpeg` process.

## Parts

| Part | File | Job |
|---|---|---|
| Web page | `web/app/page.tsx` | Shows the form, the job progress, the video, and the list of earlier jobs. |
| Proxy | `web/next.config.ts` | Sends each request for `/api/*` to `http://localhost:8000/*`. |
| API | `api/main.py` | Receives jobs, stores them, and starts the pipeline for each job. |
| Pipeline | `api/pipeline.py` | Gets the paper, writes the script, makes the voice and images, and calls the renderer. |
| Renderer | `api/render.py` | Opens the whiteboard page in Chromium, gets each frame, and sends the frames to `ffmpeg`. |
| Whiteboard | `api/render/board.html`, `api/render/board.js` | Draws one frame of a scene for a given time `t`. |
| Libraries | `api/render/rough.js`, `api/render/lucide.js`, `api/assets/Caveat.ttf` | Give the hand-drawn strokes, the icons, and the handwriting font. |
| Self-check | `api/test_pipeline.py` | Does a test of the pipeline without API keys. |

## How the parts work together
1. The user fills in the form on the web page and clicks **▶ Engage**.
2. The page sends `POST /api/jobs`. The Next.js proxy sends this request to the FastAPI server on port 8000.
3. `create_job` in `main.py` validates the request with the `JobIn` model. Then it adds a row with status `queued` to `jobs.db`.
4. `create_job` starts a new thread that runs `pipeline.run`. Then it returns the job ID immediately.
5. The page asks for `GET /api/jobs/<id>` every 2 s. It shows the `step` text and a progress bar from the `progress` value.
6. When the status is `done`, the page shows the video from `/api/output/<id>/video.mp4`. FastAPI serves this file from the `output` folder.

## How the pipeline works
`pipeline.run` does these steps in sequence. It writes the current step and progress to the database after each step.

1. **Get the paper.** `pdf_url` changes an arXiv `abs` link to the related `pdf` link. `fetch_pdf` downloads the file and stops if the file is larger than 30 MB. The function also makes sure that the file starts with `%PDF`.
2. **Get the text.** `extract` uses `pypdf` to read the text of all pages. It keeps only the first 100,000 characters. If the text has fewer than 500 characters, the job fails (for example, a scanned PDF).
3. **Write the script.** `budget` calculates the size of the script. It uses 150 words for each minute and 3 scenes for each minute, with a minimum of 3 scenes. `script` sends the paper text and the `SYSTEM` prompt to the selected model.
4. **Get structured output.** The model must return JSON that agrees with `SCHEMA`. Each scene has a heading, 2 to 4 beats of narration, a `kind`, a list of `elements`, and an `image_prompt`.
5. **Make the voice.** For each beat, `tts` sends the text to the smallest.ai API (model `lightning_v3.1`, voice `magnus`). The API returns a WAV clip at 24 kHz.
6. **Add pauses.** The pipeline adds 0.15 s of silence after each beat. It adds 0.7 s of silence after the last beat of a scene. The camera pan occurs during this pause.
7. **Make the visuals.** A `board` scene uses the element list from the script. An `image` scene uses `gpt-image-1` to make a doodle, but only if `OPENAI_API_KEY` is set.
8. **Join the audio.** `concat_wavs` writes all clips and pauses into `audio.wav`.
9. **Make the video.** `render.render_video` draws the frames and makes `video.mp4`. Then the pipeline sets the status to `done`.

If a step causes an exception, the pipeline sets the status to `error`. It keeps the first 500 characters of the error message.

## How the renderer works
1. `render_video` starts `ffmpeg` (from `imageio-ffmpeg`). `ffmpeg` reads JPEG frames from its standard input and reads `audio.wav`. It writes H.264 video and AAC audio.
2. `open_board` starts Chromium with Playwright and opens `board.html`.
3. For each scene, Python calls `loadScene(scene)` in the page once. Then it calls `drawAt(t)` once for each frame.
4. `drawAt(t)` returns the frame as a JPEG data URL. Python decodes it and writes the bytes to `ffmpeg`.
5. The renderer calculates the frame count from the total time so far, not from each scene alone. This method prevents rounding errors from adding up, so the video stays in sync with the audio.

## How the whiteboard draws a scene
`board.js` changes the scene plan into a list of draw operations. Then `drawAt(t)` shows the state of all operations at time `t`. The result depends only on `t`, so each frame is the same at each render.

- **Layout.** The model places elements on a canvas of 1000 × 560 units. `loadScene` finds the box around all elements. Then it scales this box into the area below the heading, with a maximum zoom of 2.
- **Shapes.** `rough.js` changes each rectangle, ellipse, line, arrow, and SVG path into hand-drawn strokes. The outline comes first, then the hachure fill.
- **Icons.** `lucide.js` gives the SVG parts of each icon. `svgNodeD` changes each part into path data, and `rough.js` draws it. An icon with a fill gets a colored scribble behind it.
- **Text.** The page writes text in the Caveat font. A clip rectangle shows the text from left to right.
- **Timing.**
  - The heading appears first, in 1.4 s or less, with a red underline.
  - The elements of each beat appear during the audio of that beat.
  - The sketch for a beat is complete at 85% of the beat time. Then the board stays still until the next beat starts.
- **Pen.** The page draws a marker pen at the end of the current stroke.
- **Pan.** At the end of each scene except the last, the board moves to the left in 0.5 s. This shows a clean board for the next scene.
- **Image scenes.** `tile_order` in `render.py` cuts the image into tiles of 16 × 16 pixels. Dark tiles (outline ink) appear first, in a nearest-neighbor order, like a pen. Then colored tiles appear in a diagonal sweep.

## Important details
- **No queue.** Each job runs in its own thread. Many jobs at the same time will compete for CPU, because each job starts a browser and `ffmpeg`.
- **Server restart.** At start, `init_db` sets each `queued` or `running` job to `error` with the message `interrupted (server restarted)`. The pipeline cannot continue an interrupted job.
- **Serial render.** One browser page draws all frames, one after the other. Long videos take more time to render.
- **Long papers.** The pipeline cuts the text at 100,000 characters. The model does not see the remainder of a longer paper.
- **Bad elements.** `board.js` skips an element that causes an error. It also skips an icon name that `lucide.js` does not have.
- **Claude output.** If Claude stops for a reason other than `end_turn`, the job fails with `Claude stopped early`.
- **Keys.** `SMALLEST_API_KEY` is necessary for each job. `OPENAI_API_KEY` is necessary for the `openai` model and for image scenes. Without it, the prompt asks for `board` scenes only.
- **Security.**
  - The API has no authentication. Anybody who can connect to port 8000 can start jobs and read all videos.
  - `fetch_pdf` downloads from the URL that the user gives, with redirects. A user can use this to make the server send requests to internal addresses. Keep the API on a private network.

## How to use it
1. Copy `.env.example` to `.env` in the repository root.
2. Write your API keys in `.env`.
3. In `api/`, run `uv sync`.
4. Run `uv run playwright install chromium`.
5. Run `uv run python test_pipeline.py` to do the offline self-check. The output must be `ok`.
6. Run `uv run uvicorn main:app --port 8000` to start the API.
7. In a second terminal, go to `web/` and run `npm install`.
8. Run `npm run dev`.
9. Open `http://localhost:3000` in a browser.

## Terms
| Term | Meaning in this code |
|---|---|
| job | One request to make one video. It has a row in `jobs.db` and a folder in `output/`. |
| scene | One part of the video with one heading and one sketch on a clean board. |
| beat | One or two sentences of narration in a scene. The elements of a beat appear while the voice says it. |
| element | One item that the model asks the board to draw: `icon`, `rect`, `ellipse`, `line`, `arrow`, `path`, or `text`. |
| hachure | A fill made of diagonal pen strokes. |
| pan | The camera movement to a clean board at the end of a scene. |
| tile | A square of 16 × 16 pixels of a doodle image. The board shows an image one tile at a time. |
| TTS | Text to speech: the service that changes text into a voice clip. |

---
*This explanation follows the ASD-STE100 writing rules. An AI assistant wrote it. It was not checked against the
official STE dictionary.*
