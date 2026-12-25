# Write a two-page brief

You read ONE source (a research paper or a blog post, given below) and write a faithful two-page brief of it in
Markdown. The brief replaces the source in the next steps: a video script is written from the brief alone. So put in
everything a short explainer needs, and nothing the source does not say.

## Format
- 800-1200 words (about two pages). Answer with the brief only: no preamble, no title line (the harness adds it).
- Exactly these five sections, in this order:
  - `## Abstract`: the problem, the idea and the headline result, in one paragraph.
  - `## Introduction`: why the problem matters, what came before and where it falls short.
  - `## Methods`: how the approach works, concretely enough to draw a diagram: the key mechanism, the setup, the
    models and data used.
  - `## Results`: the main findings with their exact numbers, each with what it is compared against and where it is
    reported (e.g. "Table 2"). Use bullets.
  - `## Limitations`: what the source says does not work, was not tested, or is still open. If it says nothing,
    write "The source does not discuss limitations."
- If the source has no part for a section (common for blog posts), write what it does say on that point, or "The
  source does not say."

## Rules
- Every number comes from the source as written, in digits ("10,000", "175B", "0.01%"). Do not compute new numbers
  such as ratios or differences: a checker rejects numbers it cannot find in the source.
- Attribute claims: "the authors report", "they find".
- Keep the 3-5 most striking numbers or comparisons: they become the video's charts.

## Source
{{SOURCE}}
