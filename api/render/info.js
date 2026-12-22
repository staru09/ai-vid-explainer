// Animated infographic renderer: same loadScene/drawAt contract as board.js, clean charts instead of ink.
const W = 1280, H = 720;
const LOGICAL = { w: 1000, h: 560 };
const BOX = { x: 70, y: 140, w: W - 140, h: H - 170 };
const DRAW_SHARE = 0.85;
const HEAD_S = 0.7;
const PAN_S = 0.4;
const MAX_ZOOM = 2.0;
const INK = { black: '#e8eefc', red: '#ff6b6b', blue: '#4dabf7', green: '#69db7c', orange: '#ffa94d', purple: '#da77f2', gray: '#868e96' };
const TINT = { red: '#ff6b6b', blue: '#4dabf7', green: '#69db7c', yellow: '#ffe066', orange: '#ffa94d', purple: '#da77f2', gray: '#adb5bd' };
const FONT = 'Segoe UI, Arial, sans-serif';

const cv = document.getElementById('board');
const ctx = cv.getContext('2d');
const svg = document.getElementById('measure');
let S = null;

const clamp = (v) => Math.max(0, Math.min(1, v));
const ease = (t) => t * t * (3 - 2 * t);
const pascal = (name) => name.split('-').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('');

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

function parseStat(text) {
  const m = String(text || '').trim().match(/^(-?\d+(?:\.\d+)?)(.*)$/);
  return m ? { n: parseFloat(m[1]), suffix: m[2], decimals: (m[1].split('.')[1] || '').length } : null;
}

function elementOps(e, fit) {
  const X = (x) => fit.ox + x * fit.k, Y = (y) => fit.oy + y * fit.k;
  const color = INK[e.color] || INK.black;
  const fill = TINT[e.fill] || color;
  switch (e.type) {
    case 'rect':
      return [{ kind: e.fill && e.fill !== 'none' ? 'bar' : 'box', x: X(e.x), y: Y(e.y), w: e.w * fit.k, h: e.h * fit.k,
                color, fill, wgt: Math.max(40, e.h * fit.k) }];
    case 'ellipse':
      return [{ kind: 'ellipse', x: X(e.x), y: Y(e.y), w: e.w * fit.k, h: e.h * fit.k, color, fill: e.fill && e.fill !== 'none' ? fill : null,
                wgt: Math.max(40, (e.w + e.h) * fit.k) }];
    case 'line':
      return [{ kind: 'line', x: X(e.x), y: Y(e.y), x2: X(e.x2), y2: Y(e.y2), color, wgt: Math.hypot(e.x2 - e.x, e.y2 - e.y) * fit.k }];
    case 'arrow':
      return [{ kind: 'arrow', x: X(e.x), y: Y(e.y), x2: X(e.x2), y2: Y(e.y2), color, wgt: Math.hypot(e.x2 - e.x, e.y2 - e.y) * fit.k }];
    case 'path': {
      if (!e.d) return [];
      const el = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      el.setAttribute('d', e.d);
      svg.appendChild(el);
      return [{ kind: 'path', d: e.d, el, xf: fit, color, wgt: el.getTotalLength() * fit.k }];
    }
    case 'icon': {
      const nodes = lucide.icons[pascal(e.icon || '')];
      if (!nodes) return [];
      const side = Math.min(e.w, e.h);
      return [{ kind: 'icon', nodes, x: X(e.x + (e.w - side) / 2), y: Y(e.y + (e.h - side) / 2), side: side * fit.k,
                color, fill: e.fill && e.fill !== 'none' ? TINT[e.fill] : null, wgt: side * fit.k }];
    }
    case 'text': {
      if (!e.text) return [];
      const size = Math.max(16, (e.size || 30) * fit.k);
      ctx.font = `700 ${size}px ${FONT}`;
      const width = ctx.measureText(e.text).width;
      const stat = parseStat(e.text);
      return [{ kind: stat ? 'stat' : 'text', text: e.text, stat, x: X(e.x), y: Y(e.y), size, width, color, wgt: Math.max(30, width) }];
    }
  }
  return [];
}

function bbox(elements) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  ctx.font = `700 30px ${FONT}`;
  for (const e of elements) {
    if (e.type === 'line' || e.type === 'arrow') { add(e.x, e.y); add(e.x2, e.y2); }
    else if (e.type === 'text') {
      const s = e.size || 30, w = ctx.measureText(e.text || '').width * s / 30;
      add(e.x - w / 2, e.y - s * 0.7); add(e.x + w / 2, e.y + s * 0.4);
    } else if (e.type === 'path') {
      if (!e.d) continue;
      try {
        const el = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        el.setAttribute('d', e.d); svg.appendChild(el);
        const b = el.getBBox(); add(b.x, b.y); add(b.x + b.width, b.y + b.height);
      } catch (_) {}
    } else { add(e.x, e.y); add(e.x + e.w, e.y + e.h); }
  }
  return x0 < x1 ? { x: x0, y: y0, w: x1 - x0, h: Math.max(y1 - y0, 1) } : { x: 0, y: 0, ...LOGICAL };
}

async function loadScene(scene) {
  svg.replaceChildren();
  const beats = scene.beats;
  let size = 42;
  ctx.font = `800 ${size}px ${FONT}`;
  while (size > 26 && ctx.measureText(scene.heading).width > W - 160) { size -= 2; ctx.font = `800 ${size}px ${FONT}`; }
  const headW = ctx.measureText(scene.heading).width;
  const head = [
    { kind: 'text', text: scene.heading, x: 80 + headW / 2, y: 78, size, width: headW, color: INK.black, wgt: headW },
    { kind: 'line', x: 80, y: 104, x2: 92 + headW, y2: 104, color: INK.blue, wgt: headW },
  ];

  const groups = beats.map(() => []);
  const els = scene.elements || [];
  const b = bbox(els);
  const k = Math.min(BOX.w / b.w, BOX.h / b.h, MAX_ZOOM);
  const fit = { k, ox: BOX.x + (BOX.w - b.w * k) / 2 - b.x * k, oy: BOX.y + (BOX.h - b.h * k) / 2 - b.y * k };
  els.forEach((e) => {
    const beat = Math.min(Math.max(Math.round(e.beat || 0), 0), beats.length - 1);
    try { groups[beat].push(...elementOps(e, fit)); } catch (err) { /* skip a malformed element */ }
  });

  const windows = [];
  const headEnd = Math.min(HEAD_S, beats[0] * 0.3);
  windows.push({ start: 0, end: headEnd, ops: head });
  let t = 0;
  beats.forEach((dur, i) => {
    const start = i === 0 ? headEnd : t;
    windows.push({ start, end: Math.max(start + 0.05, t + dur * DRAW_SHARE), ops: groups[i] });
    t += dur;
  });
  for (const w of windows) w.total = w.ops.reduce((a, op) => a + op.wgt, 0) || 1;
  const total = t + scene.tail;
  S = { windows, total, panStart: scene.pan ? total - PAN_S : Infinity };
}

function drawOp(op, f) {
  const a = ease(clamp(f));
  ctx.save();
  ctx.translate(-S.pan, 0);
  switch (op.kind) {
    case 'bar': {
      const h = op.h * a;
      ctx.fillStyle = op.fill;
      ctx.fillRect(op.x, op.y + op.h - h, op.w, h);
      break;
    }
    case 'box': {
      ctx.strokeStyle = op.color;
      ctx.lineWidth = 3;
      ctx.strokeRect(op.x, op.y, op.w * a, op.h);
      break;
    }
    case 'ellipse': {
      ctx.beginPath();
      ctx.ellipse(op.x + op.w / 2, op.y + op.h / 2, (op.w / 2) * a, (op.h / 2) * a, 0, 0, Math.PI * 2);
      if (op.fill) { ctx.fillStyle = op.fill; ctx.globalAlpha = 0.9; ctx.fill(); ctx.globalAlpha = 1; }
      ctx.strokeStyle = op.color; ctx.lineWidth = 3; ctx.stroke();
      break;
    }
    case 'line': case 'arrow': {
      const x2 = op.x + (op.x2 - op.x) * a, y2 = op.y + (op.y2 - op.y) * a;
      ctx.strokeStyle = op.color; ctx.lineWidth = 4; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(op.x, op.y); ctx.lineTo(x2, y2); ctx.stroke();
      if (op.kind === 'arrow' && a > 0.85) {
        const ang = Math.atan2(op.y2 - op.y, op.x2 - op.x), L = 16;
        ctx.beginPath();
        ctx.moveTo(op.x2 - L * Math.cos(ang - 0.45), op.y2 - L * Math.sin(ang - 0.45));
        ctx.lineTo(op.x2, op.y2);
        ctx.lineTo(op.x2 - L * Math.cos(ang + 0.45), op.y2 - L * Math.sin(ang + 0.45));
        ctx.stroke();
      }
      break;
    }
    case 'path': {
      ctx.setTransform(op.xf.k, 0, 0, op.xf.k, op.xf.ox - S.pan, op.xf.oy);
      ctx.strokeStyle = op.color; ctx.lineWidth = 3 / op.xf.k; ctx.lineCap = 'round';
      const L = op.el.getTotalLength();
      ctx.setLineDash([L * a, L + 1]);
      ctx.stroke(new Path2D(op.d));
      break;
    }
    case 'icon': {
      if (op.fill) {
        ctx.globalAlpha = 0.25 * a;
        ctx.fillStyle = op.fill;
        ctx.beginPath(); ctx.arc(op.x + op.side / 2, op.y + op.side / 2, op.side * 0.62, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;
      }
      const k = op.side / 24;
      ctx.setTransform(k, 0, 0, k, op.x - S.pan, op.y);
      ctx.strokeStyle = op.color; ctx.lineWidth = 2; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.globalAlpha = a;
      op.nodes.forEach(([tag, attrs]) => { const d = svgNodeD(tag, attrs); if (d) ctx.stroke(new Path2D(d)); });
      break;
    }
    case 'text': case 'stat': {
      ctx.globalAlpha = a;
      ctx.font = `700 ${op.size}px ${FONT}`;
      ctx.fillStyle = op.color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      let label = op.text;
      if (op.kind === 'stat') {
        const v = op.stat.n * a;
        label = (op.stat.decimals ? v.toFixed(op.stat.decimals) : String(Math.round(v))) + op.stat.suffix;
      }
      ctx.fillText(label, op.x, op.y);
      break;
    }
  }
  ctx.restore();
}

function drawAt(t) {
  S.pan = t > S.panStart ? W * ease(clamp((t - S.panStart) / PAN_S)) : 0;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#0b1220';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#121a2b';
  ctx.fillRect(40, 120, W - 80, H - 160);
  for (const win of S.windows) {
    if (t <= win.start && win.ops.length) break;
    const target = clamp((t - win.start) / (win.end - win.start)) * win.total;
    let acc = 0;
    for (const op of win.ops) {
      if (acc >= target) break;
      drawOp(op, Math.min(1, (target - acc) / op.wgt));
      acc += op.wgt;
    }
  }
  return cv.toDataURL('image/jpeg', 0.92);
}
