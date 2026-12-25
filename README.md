# Video harness: paper or blog post → narrated video post

Standalone copy of `safety-gram/video/` (copied 2026-12-25). It carries what it needs from the app: the five slide
styles (`explainers/`), their fonts (`fonts/`) and the topic list (`content/topics.json`). Setup: `npm install` and `npx playwright install --only-shell chromium` (both done),
`claude` signed in, `OPENAI_API_KEY` set. Jobs go to `jobs/<slug>/`; `--publish` writes `content/<slug>/` here, which
you copy into `safety-gram/content/` and seed. `post:<slug>` sources need the app's explainers, so they don't work here.

Turns one source into a 35-55 s, 1080×1350 narrated explainer (MP4 + poster) in one of our five slide styles, ready
to seed as a `kind: video` post. Inspired by the Shorts Studio pipeline (`/data/claude-animated-shorts`): the model
never writes rendering code. It fills in a small, checked JSON plan, and a fixed player turns any valid plan into video.

```bash
# plan: the `claude` CLI (Claude Code), signed in with your Claude account; no API key needed
export OPENAI_API_KEY=...                      # voice (gpt-4o-mini-tts)
export CHROMIUM_PATH=...                       # optional: Playwright finds its own Chromium otherwise
node harness.mjs 2106.09685              # arXiv id or link
node harness.mjs https://example.com/post --slug my-post --style swiss
node harness.mjs --slug lora --publish   # resume; write content/<slug>/
```

## Steps

Each step writes its file(s) in `jobs/<slug>/` (git-ignored) and is skipped when they exist, so a job resumes
where it stopped. `--from <step>` deletes that step's output and everything after it.

| step | output | what happens |
|---|---|---|
| ingest | `source.md`, `meta.json` | Fetches the source as plain text: arXiv HTML full text (abstract if there is none), a web page's article/main text, a local file, or an explainer's slide text. `meta.json` keeps title, URL and paper authors/year/arXiv id. |
| brief | `brief.md` | Claude Code in headless mode (`claude -p`, Opus, no tools, short system prompt) reads the first 60k chars of the source and answers `brief-prompt.md` with a two-page brief: Abstract, Introduction, Methods, Results (exact numbers, with their table or figure), Limitations. Checked in code: those five sections in order, 600-1500 words, and every number must appear in `source.md`. About 25 s. |
| plan | `plan.json` | Claude Code answers `plan-prompt.md` with 5-7 scenes, written from `brief.md` alone (not the full source), in about 20 s. `check()` in `harness.mjs` enforces the contract (below). |
| voice | `timing.json`, `voice.wav` | One TTS call per sentence (cached in `voice/` by text, so editing one line re-voices only that line), silence trimmed, 1.12× tempo, laid on a timeline: 0.22 s between sentences, 0.45 s between scenes. |
| render | `video.mp4`, `poster.png` | `player.html` (plan + timing + style CSS) in headless Chromium: overflow check per scene, then `seek(t)` + screenshot per frame at 30 fps piped to ffmpeg (H.264 CRF 22 + AAC). About 1 minute for a 50 s video, CPU only. |
| qa | `qa.json` | 20-60 s, ≤ 8 MB, 1080×1350, audio present. |
| publish | `content/<slug>/` | Only with `--publish`. A video of an existing carousel post goes next to it as `<slug>-video`, never over it. |

## The plan contract (`plan-prompt.md`, checked in code)

- Scene types: `title`, `points` (items appear one by one with the narration), `bars` (animated bar chart),
  `stat` (big number, counts up), `compare` (two columns), `outro`. First `title`, last `outro`, 5-7 scenes.
- Narration 85-120 words, ≤ 3 sentences per scene, ≤ 22 words per sentence, numbers as digits. Captions show each
  sentence while it is spoken (the app plays videos muted by default).
- Every number in a `bars` or `stat` scene must appear in `brief.md` (whose numbers must all be in `source.md`); text lengths are capped so nothing overflows,
  and the render step fails if something still does.
- Topics must be slugs from `content/topics.json`; style one of distill, neo-brutalist, swiss, retro-futurism, blueprint.

## Claude Code, not the API

The brief and plan steps run `claude -p` with your Claude login, so it needs no Anthropic API key or credit. The harness
removes `ANTHROPIC_API_KEY` from Claude Code's environment, because Claude Code bills that key instead of the login
when it is set. Each call is a fresh session with no tools, MCP servers or skills (`--tools "" --strict-mcp-config
--disable-slash-commands`): the text is already in the prompt, and those definitions would add about 32k input tokens
to every call. Problems found by the checks go back with the previous answer, 3 tries per step. Every call logs its
tokens and API-equivalent cost; for the LoRA paper the brief was ~$0.31 and the plan ~$0.12 (on a Claude plan this
counts toward usage limits, it is not billed).

If Claude Code can't run (not installed, signed out, usage limit), the step writes `brief.prompt.md` or
`plan.prompt.md` and exits with code 3. Any agent can then write `brief.md` or `plan.json` by hand and rerun
`node harness.mjs --slug <slug>`; the same checks apply to `plan.json`.

Jobs planned before the brief step existed keep their plan: the brief step is skipped while `plan.json` exists, so
`--style` and `--from voice` cost no Claude call. `--from brief` gives them a brief and a new plan.

## Controls

| want to change | how |
|---|---|
| Visual style | `--style distill\|neo-brutalist\|swiss\|retro-futurism\|blueprint`. On an existing job it re-renders only (about 1 min); plan and voice stay. Without it, Claude picks one in the plan. |
| Words on screen, narration, scene order | Edit `jobs/<slug>/plan.json`, then `--from voice` (changed lines are re-voiced, the rest come from the cache). The same checks run on your edits. |
| What the video is built from | Edit `jobs/<slug>/brief.md` (e.g. add a result, drop a section), then `--from plan` |
| A fresh brief and plan from Claude | `--from brief` |
| A fresh plan from the same brief | `--from plan` |
| Re-fetch the source | `--from ingest` |
| Name of the job / post | `--slug <name>` |
| Feed date | `--date 2026-12-24T12:00:00Z` (default: now, at publish) |
| Voice, speed | `tts()` (model, voice `cedar`, delivery) and `TEMPO` in `harness.mjs` |
| Look of a style | `explainers/styles/<style>.css` (shared with carousels); video-only parts in `player.html` |
| Animation timing | `XF` (crossfade) and the reveal times in `seek()` in `player.html` |

## Changing things

- New scene type: add its fields to `plan-prompt.md`, its checks to `check()`, and its HTML + animation to `player.html`.
- Brief sections or length: `brief-prompt.md` and `BRIEF_SECTIONS` / `checkBrief()` in `harness.mjs`.
- Voice: `tts()` in `harness.mjs` (model, voice `cedar`, delivery instructions) and `TEMPO`.
- Look: the scenes are `<section class="slide">` elements, so `explainers/base.css` and `explainers/styles/*.css`
  apply as they do to carousels; video-only CSS (captions, progress bar, bars) is in `player.html`.
