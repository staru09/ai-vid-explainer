"""Base class for LLM-written Manim scenes. Runs inside the Manim container with spec.json in the working dir.

The LLM writes `class Main(Base)` with `body(self)` and calls `self.beat(*animations)` once per narration beat.
Base writes the heading, keeps every beat on the audio clock and fades out in the scene's tail, so the scene
lasts exactly spec["total"] seconds whatever the LLM's animations do."""
import json
import textwrap
from pathlib import Path

from manim import *  # noqa: F403 (re-exported to the scene file)

config.background_color = "#111111"


class Base(Scene):
    def setup(self):
        self.spec = json.loads(Path("spec.json").read_text())
        self.beats = self.spec["beats"]  # seconds per beat, from the voice clips
        self.k, self.target = 0, 0.0

    def beat(self, *animations, share=0.8):
        if self.k >= len(self.beats):
            raise RuntimeError(f"self.beat() was called more than {len(self.beats)} times; this scene has exactly "
                               f"{len(self.beats)} beats")
        self.target += self.beats[self.k]
        self.k += 1
        if animations:
            self.play(*animations, run_time=max(0.2, (self.target - self.renderer.time) * share))
        rest = self.target - self.renderer.time  # self-correcting: an overrun is taken out of the next beat
        if rest > 1 / 48:
            self.wait(rest)

    def body(self):
        raise NotImplementedError

    def construct(self):
        heading = Text(self.spec["heading"], font_size=44, weight=BOLD).to_edge(UP, buff=0.35)
        self.play(Write(heading), run_time=min(0.7, self.beats[0] * 0.4))
        self.body()
        while self.k < len(self.beats):
            self.beat()
        end = self.spec["total"]
        if self.renderer.time > end:
            raise RuntimeError(f"the scene ran {self.renderer.time - end:.1f}s longer than its narration; "
                               "animate only through self.beat(), never self.play() or self.wait()")
        if end - self.renderer.time > 0.3 and self.mobjects:
            self.play(*[FadeOut(m) for m in self.mobjects], run_time=min(0.5, end - self.renderer.time - 0.1))
        if end - self.renderer.time > 1 / 48:
            self.wait(end - self.renderer.time)


class Fallback(Base):
    """Narration cards: used when the LLM's scene fails twice."""

    def body(self):
        prev = None
        for text in self.spec["texts"]:
            card = Text("\n".join(textwrap.wrap(text, 46)), font_size=34, line_spacing=1.3).move_to(DOWN * 0.4)
            self.beat(*([FadeOut(prev)] if prev else []), FadeIn(card, shift=UP * 0.2))
            prev = card
