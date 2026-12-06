// Whiteboard renderer driven by render.py: loadScene(scene) once per scene, then drawAt(t) per frame.
// drawAt is a pure function of t (except the image-tile cache), so frames are deterministic.
const W = 1280, H = 720;
const LOGICAL = { w: 1000, h: 560 };             // coordinate space the LLM lays out in
const BOX = { x: 70, y: 150, w: W - 140, h: H - 180 };  // where that space lands, under the heading
const DRAW_SHARE = 0.85;  // a beat's drawing finishes by this fraction of its audio
const HEAD_S = 1.4;       // max time spent writing the heading
const PAN_S = 0.5;        // camera pan to a fresh board at the end of a scene
const MAX_ZOOM = 2.0;
const FILL_SPEED = 0.35;  // hachure lines draw this much faster than outlines (weight per px)
const INK = { black: '#1e1e1e', red: '#e03131', blue: '#1971c2', green: '#2f9e44', orange: '#e8590c', purple: '#9c36b5', gray: '#868e96' };
const TINT = { red: '#ffa8a8', blue: '#74c0fc', green: '#8ce99a', yellow: '#ffe066', orange: '#ffc078', purple: '#e599f7', gray: '#ced4da' };

const cv = document.getElementById('board');
const ctx = cv.getContext('2d');
const svg = document.getElementById('measure');
const gen = rough.generator();
let S = null;  // current scene plan

const clamp = (v) => Math.max(0, Math.min(1, v));
const ease = (t) => t * t * (3 - 2 * t);
const pascal = (name) => name.split('-').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');

function measurePath(d) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  el.setAttribute('d', d);
  svg.appendChild(el);
  return el;
}

// One drawable -> stroke ops, one per subpath so dashes reveal each pen stroke in turn.
function strokeOps(drawable, xf, kind) {
  const ops = [];
  for (const p of gen.toPaths(drawable)) {
    if ((!p.fill || p.fill === 'none') && (!p.stroke || p.stroke === 'none')) continue;  // invisible outline of a fill-only shape
    if (p.fill && p.fill !== 'none') {  // solid fill: fades in
      ops.push({ kind: 'solid', path: new Path2D(p.d), color: p.fill, xf, w: 40 });
      continue;
    }
    for (const d of p.d.split(/(?=M)/)) {
      const el = measurePath(d);
      const len = el.getTotalLength() * xf.k;
      if (len < 0.5) continue;
      ops.push({ kind, path: new Path2D(d), el, len, color: p.stroke, width: p.strokeWidth, xf,
                 w: kind === 'hatch' ? len * FILL_SPEED : len });
    }
  }
  return ops;
}

function opts(seed, k, extra) {
  // rough's randomness is in local units; keep the wobble ~constant in pixels whatever the scale
  return Object.assign({ seed, roughness: 1, bowing: 1, maxRandomnessOffset: 2.2 / k, strokeWidth: 3 / k,
                         hachureGap: 8 / k, fillWeight: 1.8 / k, disableMultiStrokeFill: true }, extra);
}

// shape builder in local coords -> outline ops then fill ops (outline first, like a person would)
function shapeOps(build, xf, seed, color, fill, fillStyle) {
  const ink = INK[color] || INK.black;
  const ops = strokeOps(build(opts(seed, xf.k, { stroke: ink })), xf, 'stroke');
  if (fill && TINT[fill]) {
    const fopts = opts(seed + 7, xf.k, { stroke: 'none', fill: TINT[fill], fillStyle: fillStyle || 'hachure' });
    ops.push(...strokeOps(build(fopts), xf, 'hatch'));
  }
  return ops;
}

function svgNodeD(tag, a) {
  const n = (k) => parseFloat(a[k] || 0);
  switch (tag) {
    case 'path': return a.d;
    case 'line': return `M${n('x1')} ${n('y1')}L${n('x2')} ${n('y2')}`;
    case 'polyline': case 'polygon': {
      const pts = a.points.trim().split(/[\s,]+/).map(Number);
      let d = `M${pts[0]} ${pts[1]}`;
      for (let i = 2; i < pts.length; i += 2) d += `L${pts[i]} ${pts[i + 1]}`;
      return tag === 'polygon' ? d + 'Z' : d;
    }
    case 'circle': case 'ellipse': {
      const rx = n('r') || n('rx'), ry = n('r') || n('ry'), cx = n('cx'), cy = n('cy');
      return `M${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}`;
    }
    case 'rect': {
      const x = n('x'), y = n('y'), w = n('width'), h = n('height');
      return `M${x} ${y}h${w}v${h}h${-w}Z`;
    }
  }
  return '';
}

function elementOps(e, fit, i) {
  const seed = i * 13 + 1;
  const X = (x) => fit.ox + x * fit.k, Y = (y) => fit.oy + y * fit.k;
  const base = { k: fit.k, ox: fit.ox, oy: fit.oy };
  const color = INK[e.color] || INK.black;
  switch (e.type) {
    case 'rect': return shapeOps((o) => gen.rectangle(e.x, e.y, e.w, e.h, o), base, seed, e.color, e.fill, e.fill_style);
    case 'ellipse': return shapeOps((o) => gen.ellipse(e.x + e.w / 2, e.y + e.h / 2, e.w, e.h, o), base, seed, e.color, e.fill, e.fill_style);
    case 'line': return shapeOps((o) => gen.line(e.x, e.y, e.x2, e.y2, o), base, seed, e.color);
    case 'path': return e.d ? shapeOps((o) => gen.path(e.d, o), base, seed, e.color) : [];
    case 'arrow': {
      const a = Math.atan2(e.y2 - e.y, e.x2 - e.x), L = 16;
      const head = `M${e.x2 - L * Math.cos(a - 0.45)} ${e.y2 - L * Math.sin(a - 0.45)}L${e.x2} ${e.y2}L${e.x2 - L * Math.cos(a + 0.45)} ${e.y2 - L * Math.sin(a + 0.45)}`;
      return [...shapeOps((o) => gen.line(e.x, e.y, e.x2, e.y2, o), base, seed, e.color),
              ...shapeOps((o) => gen.path(head, Object.assign(o, { roughness: 0.6 })), base, seed + 1, e.color)];
    }
    case 'icon': {
      const nodes = lucide.icons[pascal(e.icon || '')];
      const side = Math.min(e.w, e.h);
      if (!nodes) return [];
      const k = fit.k * side / 24;
      const xf = { k, ox: X(e.x + (e.w - side) / 2), oy: Y(e.y + (e.h - side) / 2) };
      const ops = [];
      nodes.forEach(([tag, attrs], j) => {
        const d = svgNodeD(tag, attrs);
        if (d) ops.push(...strokeOps(gen.path(d, opts(seed + j, k, { stroke: color, roughness: 0.7 })), xf, 'stroke'));
      });
      if (e.fill && TINT[e.fill]) {  // coloured blob scribbled in behind the icon
        const blob = gen.circle(e.x + e.w / 2, e.y + e.h / 2, side * 1.1,
                                opts(seed + 3, fit.k, { stroke: 'none', fill: TINT[e.fill], fillStyle: e.fill_style || 'hachure' }));
        ops.push(...strokeOps(blob, base, 'hatch'));
      }
      return ops;
    }
    case 'text': {
      if (!e.text) return [];
      const size = Math.max(14, (e.size || 30) * fit.k);
      ctx.font = `${size}px Hand`;
      const width = ctx.measureText(e.text).width;
      return [{ kind: 'text', text: e.text, x: X(e.x) - width / 2, y: Y(e.y), size, width, color, w: width * 1.4 }];
    }
  }
  return [];
}

function bbox(elements) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  ctx.font = '30px Hand';
  for (const e of elements) {
    if (e.type === 'line' || e.type === 'arrow') { add(e.x, e.y); add(e.x2, e.y2); }
    else if (e.type === 'text') {
      const s = e.size || 30, w = ctx.measureText(e.text || '').width * s / 30;
      add(e.x - w / 2, e.y - s * 0.7); add(e.x + w / 2, e.y + s * 0.4);
    } else if (e.type === 'path') {
      if (!e.d) continue;
      try { const b = measurePath(e.d).getBBox(); add(b.x, b.y); add(b.x + b.width, b.y + b.height); } catch (_) {}
    } else { add(e.x, e.y); add(e.x + e.w, e.y + e.h); }
  }
  return x0 < x1 ? { x: x0, y: y0, w: x1 - x0, h: Math.max(y1 - y0, 1) } : { x: 0, y: 0, ...LOGICAL };
}

async function loadScene(scene) {
  svg.replaceChildren();
  await document.fonts.load('40px Hand');
  const beats = scene.beats;
  const head = [];
  {
    let size = 64;
    ctx.font = `${size}px Hand`;
    while (size > 32 && ctx.measureText(scene.heading).width > W - 160) { size -= 4; ctx.font = `${size}px Hand`; }
    const width = ctx.measureText(scene.heading).width;
    head.push({ kind: 'text', text: scene.heading, x: 80, y: 95, size, width, color: INK.black, w: width * 1.4 });
    const xf = { k: 1, ox: 0, oy: 0 };
    head.push(...strokeOps(gen.line(78, 112, 92 + width, 108, opts(5, 1, { stroke: INK.red, strokeWidth: 4 })), xf, 'stroke'));
  }

  const groups = beats.map(() => []);
  let image = null;
  if (scene.image) {
    image = new Image();
    image.src = scene.image.src;
    await image.decode();
    const s = Math.min(BOX.w / image.width, BOX.h / image.height);
    const off = document.createElement('canvas');
    off.width = W; off.height = H;
    // outline-only copy: the first pass traces just the dark ink, the second paints in the colour
    const ink = document.createElement('canvas');
    ink.width = image.width; ink.height = image.height;
    const ig = ink.getContext('2d');
    ig.drawImage(image, 0, 0);
    const px = ig.getImageData(0, 0, ink.width, ink.height);
    for (let i = 0; i < px.data.length; i += 4) {
      if (Math.max(px.data[i], px.data[i + 1], px.data[i + 2]) >= scene.image.dark) px.data[i + 3] = 0;
    }
    ig.putImageData(px, 0, 0);
    image = { img: image, ink, tiles: scene.image.tiles, outline: scene.image.outline, t: scene.image.tile, s,
              x: BOX.x + (BOX.w - image.width * s) / 2, y: BOX.y + (BOX.h - image.height * s) / 2, off, done: 0 };
    // the doodle reveals steadily across every beat
    const per = Math.ceil(image.tiles.length / beats.length);
    beats.forEach((_, b) => groups[b].push({ kind: 'tiles', from: b * per, to: Math.min((b + 1) * per, image.tiles.length), w: 1 }));
  } else {
    const els = scene.elements || [];
    const b = bbox(els);
    const k = Math.min(BOX.w / b.w, BOX.h / b.h, MAX_ZOOM);
    const fit = { k, ox: BOX.x + (BOX.w - b.w * k) / 2 - b.x * k, oy: BOX.y + (BOX.h - b.h * k) / 2 - b.y * k };
    els.forEach((e, i) => {
      const beat = Math.min(Math.max(Math.round(e.beat || 0), 0), beats.length - 1);
      try { groups[beat].push(...elementOps(e, fit, i)); } catch (err) { /* skip a malformed element */ }
    });
  }

  // timing windows: heading, then each beat's drawing within its audio
  const windows = [];
  const headEnd = Math.min(HEAD_S, beats[0] * 0.3);
  windows.push({ start: 0, end: headEnd, ops: head });
  let t = 0;
  beats.forEach((dur, i) => {
    const start = i === 0 ? headEnd : t;
    windows.push({ start, end: Math.max(start + 0.05, t + dur * DRAW_SHARE), ops: groups[i] });
    t += dur;
  });
  for (const w of windows) w.total = w.ops.reduce((a, op) => a + op.w, 0) || 1;
  const total = t + scene.tail;
  S = { windows, image, total, panStart: scene.pan ? total - PAN_S : Infinity };
}

function local(op, x, y) { return [op.xf.ox + x * op.xf.k, op.xf.oy + y * op.xf.k]; }

function drawOp(op, f) {
  switch (op.kind) {
    case 'stroke': case 'hatch': {
      ctx.save();
      ctx.setTransform(op.xf.k, 0, 0, op.xf.k, op.xf.ox - S.pan, op.xf.oy);
      ctx.strokeStyle = op.color;
      ctx.lineWidth = op.width;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      const L = op.len / op.xf.k;
      if (f < 1) ctx.setLineDash([L * f, L + 1]);
      ctx.stroke(op.path);
      ctx.restore();
      if (f < 1) { const p = op.el.getPointAtLength(L * f); return local(op, p.x, p.y); }
      return null;
    }
    case 'solid': {
      ctx.save();
      ctx.setTransform(op.xf.k, 0, 0, op.xf.k, op.xf.ox - S.pan, op.xf.oy);
      ctx.globalAlpha = f;
      ctx.fillStyle = op.color;
      ctx.fill(op.path);
      ctx.restore();
      return null;
    }
    case 'text': {
      ctx.save();
      ctx.translate(-S.pan, 0);
      ctx.beginPath();
      ctx.rect(op.x - 10, op.y - op.size * 1.2, (op.width + 10) * f + 10, op.size * 1.8);
      ctx.clip();
      ctx.font = `${op.size}px Hand`;
      ctx.fillStyle = op.color;
      ctx.textBaseline = 'middle';
      ctx.fillText(op.text, op.x, op.y);
      ctx.restore();
      return f < 1 ? [op.x + op.width * f, op.y + op.size * 0.2] : null;
    }
    case 'tiles': {
      const im = S.image, n = Math.floor(op.from + (op.to - op.from) * f);
      const g = im.off.getContext('2d');
      if (n < im.done) { g.clearRect(0, 0, W, H); im.done = 0; }
      for (let i = im.done; i < n; i++) {
        const [tx, ty] = im.tiles[i];
        g.drawImage(i < im.outline ? im.ink : im.img, tx, ty, im.t, im.t,
                    im.x + tx * im.s, im.y + ty * im.s, im.t * im.s + 0.5, im.t * im.s + 0.5);
      }
      im.done = Math.max(im.done, n);
      if (f < 1 && n > 0) { const [tx, ty] = im.tiles[n - 1]; return [im.x + (tx + im.t / 2) * im.s, im.y + (ty + im.t / 2) * im.s]; }
      return null;
    }
  }
  return null;
}

function drawPen(x, y, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-Math.PI / 4.6);
  ctx.shadowColor = 'rgba(0,0,0,0.25)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetX = 6;
  ctx.shadowOffsetY = 8;
  ctx.fillStyle = '#2b2b2b';
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(-7, 22); ctx.lineTo(7, 22); ctx.closePath(); ctx.fill();  // nib
  ctx.shadowColor = 'transparent';
  ctx.fillStyle = '#f1f3f5';
  ctx.beginPath(); ctx.roundRect(-14, 22, 28, 150, 6); ctx.fill();  // barrel
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.roundRect(-15, 22, 30, 38, 5); ctx.fill();   // coloured grip
  ctx.beginPath(); ctx.roundRect(-16, 150, 32, 48, 8); ctx.fill();  // cap
  ctx.fillStyle = 'rgba(255,255,255,0.35)';
  ctx.fillRect(-9, 64, 5, 84);  // highlight
  ctx.restore();
}

function drawAt(t) {
  S.pan = t > S.panStart ? W * ease(clamp((t - S.panStart) / PAN_S)) : 0;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  // timing follows op order (outline, then its fill), but fills always sit under ink
  const fills = [], inks = [];
  for (const win of S.windows) {
    if (t <= win.start && win.ops.length) break;
    const target = clamp((t - win.start) / (win.end - win.start)) * win.total;
    let acc = 0;
    for (const op of win.ops) {
      if (acc >= target) break;
      (op.kind === 'stroke' || op.kind === 'text' ? inks : fills).push([op, Math.min(1, (target - acc) / op.w)]);
      acc += op.w;
    }
  }
  let pen = null, penColor = INK.black;
  for (const [op, f] of [...fills, ...inks]) {
    const p = drawOp(op, f);
    if (p) { pen = p; penColor = op.kind === 'tiles' ? INK.black : op.color; }
  }
  if (S.image) ctx.drawImage(S.image.off, -S.pan, 0);
  if (pen) drawPen(pen[0] - S.pan, pen[1], penColor);
  return cv.toDataURL('image/jpeg', 0.92);
}
