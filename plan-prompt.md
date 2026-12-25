# Plan a safetygram video

You turn ONE source (a research paper or a blog post) into a short narrated explainer video for
safetygram, a feed of short visual AI explainers. You get a two-page brief of the source (abstract, introduction,
methods, results, limitations), written from the full text. Answer with ONE JSON object in a ```json block, nothing else.

## The video
- 35-55 seconds, 1080x1350 portrait, played muted by default (the narration is also shown as captions).
- 5-7 scenes. First scene `title`, last scene `outro`. One idea per scene.
- Narration: 85-120 words in total, 1-3 short sentences per scene, each sentence at most 22 words. Plain English, as
  if explaining to a smart friend. Say what the paper found and why it matters; do not narrate what the screen shows.
- Every fact and number comes from the brief. Numbers in `bars` and `stat` scenes must appear in the brief
  as written (a checker rejects numbers it cannot find). Say "the authors report" for claims, not "it is true that".
- Write numbers as digits in the narration too ("10,000 times", "65B", "48 GB"): it is shown as captions, and
  the voice reads digits correctly.
- On-screen text is short: the narration carries detail, the screen carries the key words and numbers.

## JSON shape
```
{
  "title": "post title, at most 70 chars",
  "caption": "1-2 sentence feed caption, at most 220 chars",
  "topics": ["one or two topic slugs from the list below"],
  "style": "distill | neo-brutalist | swiss | retro-futurism | blueprint",
  "footer": "short source line shown bottom right, e.g. 'Hu et al. 2021' (at most 40 chars)",
  "scenes": [ scene, ... ]
}
```
Every scene has `type`, `narration` (string) and optionally `kicker` (small label at the top, at most 32 chars).
Scene types and their fields (limits in characters):
- `title`: `title` (≤70), `subtitle` (≤140, optional).
- `points`: `heading` (≤60), `items` (2-4 strings, each ≤80), `numbered` (default true). Items appear one by one
  while the narration plays, so order them the way the narration talks about them.
- `bars`: `heading` (≤60), `bars` (2-6 of `{label ≤26, value number, display? string, highlight? bool}`), `unit`
  (optional suffix like "%"), `source` (≤80, e.g. "Table 2"). Use for comparisons the source reports.
- `stat`: `heading` (≤60, optional), `value` (number), `display` (optional formatted string such as "10,000×"),
  `label` (≤90), `source` (≤80).
- `compare`: `heading` (≤60), `left` and `right`, each `{title ≤30, lines: 1-3 strings each ≤60}`.
- `outro`: `takeaway` (≤90, the one thing to remember), `link` (the source URL, short form like arxiv.org/abs/2106.09685).

Text may use **bold** for one or two key words. No other markup, no emoji.

## Style choice
distill (default, calm figure page), neo-brutalist (bold, opinionated takes), swiss (clean, numbers-heavy),
retro-futurism (futures, compute, agents), blueprint (systems, architecture, engineering).

## Topics
{{TOPICS}}

## Brief of the source
{{BRIEF}}
