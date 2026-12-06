"use client";

import { useEffect, type CSSProperties, type ReactNode } from "react";

// A low-poly CRT television built from CSS 3-D boxes, in the PS1 style: wood cabinet, dark metal front with a
// control strip, a house-shaped antenna base with rabbit ears, two feet and chunky pixelated textures.
// The page lives on the front face, so it stays real, clickable DOM. Drag anywhere off the screen to turn the set.

function Box({ className, w, h, d }: { className: string; w: number; h: number; d: number }) {
  return (
    <div className={`box ${className}`} style={{ "--w": `${w}px`, "--h": `${h}px`, "--d": `${d}px` } as CSSProperties}>
      {["front", "back", "left", "right", "top", "bottom"].map((f) => <i key={f} className={`f-${f}`} />)}
    </div>
  );
}

// tiny tileable canvas, scaled up with image-rendering: pixelated for the PS1 look
function texture(px: (x: number, y: number, n: number) => [number, number, number]) {
  const size = 64, c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!, img = g.createImageData(size, size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const n = (Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1;  // fixed per-pixel noise in [-1, 1]
      img.data.set([...px(x, y, n), 255], (y * size + x) * 4);
    }
  g.putImageData(img, 0, 0);
  return `url(${c.toDataURL()})`;
}

const TAU = Math.PI * 2;
const wood = (x: number, y: number, n: number): [number, number, number] => {
  // long stripes with a slow wobble; the tile is stretched 2:1 along the boards in CSS
  const grain = Math.sin(TAU * (y / 64) * 7 + 0.6 * Math.sin(TAU * x / 64) + 0.25 * Math.sin(TAU * (y / 64) * 3));
  const k = 1 + 0.1 * grain + 0.06 * n + (Math.abs(grain) > 0.97 ? -0.12 : 0);  // darker lines at the ring edges
  return [178 * k, 104 * k, 52 * k];
};
const metal = (_x: number, _y: number, n: number): [number, number, number] => {
  const k = 60 + 9 * n + (n > 0.93 ? 30 : 0);  // a few bright scratches
  return [k, k, k + 3];
};

export default function TV({ children }: { children: ReactNode }) {
  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty("--wood", texture(wood));
    root.style.setProperty("--metal", texture(metal));
    let rx = -7, ry = 18, drag: { x: number; y: number; rx: number; ry: number } | null = null;
    const apply = () => {
      root.style.setProperty("--rx", `${rx}deg`);
      root.style.setProperty("--ry", `${ry}deg`);
    };
    const down = (e: PointerEvent) => {
      if (e.button !== 0 || (e.target as Element).closest(".screen")) return;
      (document.activeElement as HTMLElement | null)?.blur();  // a focused form straightens the set; let it turn again
      drag = { x: e.clientX, y: e.clientY, rx, ry };
      root.classList.add("orbiting");
    };
    const move = (e: PointerEvent) => {
      if (!drag) return;
      ry = Math.max(-75, Math.min(75, drag.ry + (e.clientX - drag.x) * 0.3));
      rx = Math.max(-35, Math.min(25, drag.rx - (e.clientY - drag.y) * 0.25));
      apply();
    };
    const up = () => {
      drag = null;
      root.classList.remove("orbiting");
    };
    apply();
    window.addEventListener("pointerdown", down);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, []);

  return (
    <div className="tv">
      <div className="front">{children}</div>
      {["top", "bottom", "left", "right", "back"].map((f) => <i key={f} className={`face ${f}`} aria-hidden="true" />)}
      <div className="antenna" aria-hidden="true">
        <Box className="base" w={130} h={56} d={90} />
        <i className="roof l" />
        <i className="roof r" />
        <i className="rod l" />
        <i className="rod r" />
      </div>
      <Box className="foot l" w={80} h={30} d={60} />
      <Box className="foot r" w={80} h={30} d={60} />
    </div>
  );
}
