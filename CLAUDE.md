# video-generation-harness

Turns a research paper or blog post into a 35-55 s narrated 1080x1350 explainer video. Read README.md first.

- Run: `node harness.mjs <arxiv id | URL | file.md> [--slug s] [--style distill|neo-brutalist|swiss|retro-futurism|blueprint] [--from ingest|brief|plan|voice|render|qa]`
- Steps write files in `jobs/<slug>/` and are skipped when those exist; `--from` redoes a step and everything after it.
- The brief and plan steps call `claude -p` (Claude login, ~$0.43 per video at API prices). Voice needs `OPENAI_API_KEY`.
- Exit code 3 means Claude Code could not run: answer `jobs/<slug>/<step>.prompt.md` by writing the step's file
  (`brief.md` or `plan.json`), then rerun `node harness.mjs --slug <slug>`.
- After a run, check `jobs/<slug>/brief.md`, `plan.json`, `qa.json` and watch `video.mp4`.
