#!/usr/bin/env node
// Paper or blog post -> narrated safetygram video (1080x1350 MP4 + poster), ready to seed as a `kind: video` post.
//
//   node harness.mjs <source> [--slug s] [--style name] [--from step] [--publish] [--date ISO]
//   node harness.mjs --slug s [--from step] [--publish]          (resume an existing job)
//
// <source>: an arXiv id or link, any http(s) blog/article URL, a local .md/.txt/.html file, or post:<slug> (one of
// our explainers). Steps run in order; each writes one file in jobs/<slug>/ and is skipped when that file
// exists, so a failed or edited job resumes where it stopped. --from <step> deletes that step's output and later.
//
//   ingest  -> source.md, meta.json   fetch the source, keep plain text
//   brief   -> brief.md               Claude Code (`claude -p`, your Claude login) reads the source and writes a 2-page
//                                     brief (abstract, introduction, methods, results, limitations) from
//                                     brief-prompt.md; every number must be in the source. Later steps use this.
//   plan    -> plan.json              Claude Code writes scenes + narration from the brief (plan-prompt.md).
//                                     Both Claude steps are checked in code, errors go back for 2 more tries. If Claude
//                                     Code can't run: writes <step>.prompt.md and stops, so an agent can write the file.
//   voice   -> timing.json, voice.wav OpenAI TTS, one call per sentence (cached), laid out on a timeline
//   render  -> video.mp4, poster.png  player.html in headless Chromium, one screenshot per frame -> ffmpeg
//   qa      -> qa.json                duration 20-60 s, <= 8 MB, 1080x1350, has audio
//   publish -> content/<slug>/        only with --publish (copy it into safety-gram/content/, then `make seed`)
//
// Needs: the `claude` CLI signed in (plan), OPENAI_API_KEY (voice), playwright (`npm install`), CHROMIUM_PATH (optional).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = HERE // explainers/ (style CSS), content/topics.json, and content/<slug>/ for --publish
const STYLES = ['distill', 'neo-brutalist', 'swiss', 'retro-futurism', 'blueprint']
const STEPS = ['ingest', 'brief', 'plan', 'voice', 'render', 'qa', 'publish']
const OUTPUTS = { ingest: ['source.md', 'meta.json'], brief: ['brief.md'], plan: ['plan.json'], voice: ['timing.json', 'voice.wav'], render: ['video.html', 'video.mp4', 'poster.png'], qa: ['qa.json'], publish: [] }
const FPS = 30
const TEMPO = 1.12 // voice speed-up after TTS
const MODEL = 'opus' // Claude Code model alias
const UA = 'safetygram-video/1.0'

const die = (msg, code = 1) => { console.error(msg); process.exit(code) }
const log = (...a) => console.log('·', ...a)
const read = (f) => fs.readFileSync(f, 'utf8')
const writeJSON = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n')
const slugify = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60)

// ---------- args ----------
const argv = process.argv.slice(2)
const opt = {}
const pos = []
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  if (a === '--publish') opt.publish = true
  else if (a.startsWith('--')) opt[a.slice(2)] = argv[++i]
  else pos.push(a)
}
if (opt.from && !STEPS.includes(opt.from)) die(`--from must be one of ${STEPS.join(', ')}`)
if (opt.style && !STYLES.includes(opt.style)) die(`--style must be one of ${STYLES.join(', ')}`)

const arxivId = (s) => (s.match(/(?:arxiv\.org\/(?:abs|pdf|html)\/)?(\d{4}\.\d{4,5})(?:v\d+)?/) || [])[1]

function defaultSlug(src) {
  if (src.startsWith('post:')) return src.slice(5)
  const id = arxivId(src)
  if (id) return 'arxiv-' + id.replace('.', '-')
  if (/^https?:/.test(src)) { const u = new URL(src); return slugify(u.pathname.split('/').filter(Boolean).pop() || u.hostname) }
  return slugify(path.basename(src).replace(/\.[^.]+$/, ''))
}

if (!pos[0] && !opt.slug) die('usage: node harness.mjs <source> [--slug s] [--style name] [--from step] [--publish]')
const slug = opt.slug || defaultSlug(pos[0])
const JOB = path.join(HERE, 'jobs', slug)
fs.mkdirSync(path.join(JOB, 'voice'), { recursive: true })
const J = (f) => path.join(JOB, f)
const reqFile = J('request.json')
const req = fs.existsSync(reqFile) ? JSON.parse(read(reqFile)) : {}
if (pos[0]) req.source = pos[0]
// A new --style on an existing job only needs a re-render: the plan and voice stay.
if (opt.style && opt.style !== (req.style ?? (fs.existsSync(J('plan.json')) && JSON.parse(read(J('plan.json'))).style)) && fs.existsSync(J('timing.json')) && !opt.from) opt.from = 'render'
if (opt.style) req.style = opt.style
if (opt.date) req.date = opt.date
if (!req.source) die(`no job ${slug} yet: give a source`)
writeJSON(reqFile, req)

if (opt.from) for (const s of STEPS.slice(STEPS.indexOf(opt.from))) for (const f of OUTPUTS[s]) fs.rmSync(J(f), { force: true })

// ---------- ingest ----------
function htmlToText(html) {
  const pick = html.match(/<article[\s\S]*?<\/article>/i)?.[0] || html.match(/<main[\s\S]*?<\/main>/i)?.[0] || html
  return pick
    .replace(/<(script|style|svg|nav|header|footer|noscript|form|button)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<math[\s\S]*?alttext="([^"]*)"[\s\S]*?<\/math>/gi, ' $1 ')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|figcaption|caption|br)>|<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim()
}
const metaTag = (html, name) => [...html.matchAll(new RegExp(`<meta[^>]+name="${name}"[^>]+content="([^"]*)"`, 'gi'))].map((m) => m[1])

async function get(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' })
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`)
  return r.text()
}

async function ingest() {
  const src = req.source
  let meta = { source: src }
  let text
  if (src.startsWith('post:')) {
    const s = src.slice(5)
    const html = path.join(ROOT, 'explainers', s + '.html')
    if (!fs.existsSync(html)) die(`no explainer ${html}`)
    text = htmlToText(read(html))
    const post = JSON.parse(read(path.join(ROOT, 'content', s, 'post.json')))
    meta = { ...meta, title: post.title, paper: post.paper, topics: post.topics, url: post.paper?.arxiv_id ? `https://arxiv.org/abs/${post.paper.arxiv_id}` : undefined }
  } else if (arxivId(src)) {
    const id = arxivId(src)
    const abs = await get(`https://arxiv.org/abs/${id}`)
    const authors = metaTag(abs, 'citation_author')
    const year = Number((metaTag(abs, 'citation_date')[0] || '').slice(0, 4)) || undefined
    const surname = (a) => a.split(',')[0].trim()
    meta = { ...meta, title: metaTag(abs, 'citation_title')[0], url: `https://arxiv.org/abs/${id}`,
      paper: { authors: authors.length > 2 ? `${surname(authors[0])} et al.` : authors.map(surname).join(' and '), year, arxiv_id: id } }
    try { text = htmlToText(await get(`https://arxiv.org/html/${id}`)) } catch { text = '' }
    if (text.length < 2000) { log('no arXiv HTML full text: using the abstract only'); text = htmlToText(abs.match(/<blockquote class="abstract[\s\S]*?<\/blockquote>/)?.[0] || abs) }
  } else if (/^https?:/.test(src)) {
    const html = await get(src)
    meta = { ...meta, title: htmlToText(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || ''), url: src }
    text = htmlToText(html)
  } else {
    if (!fs.existsSync(src)) die(`no such file ${src}`)
    text = /\.html?$/i.test(src) ? htmlToText(read(src)) : read(src)
    meta.title = path.basename(src)
  }
  if (text.length < 500) die(`source text is only ${text.length} chars: nothing to explain`)
  fs.writeFileSync(J('source.md'), text.slice(0, 120_000))
  writeJSON(J('meta.json'), meta)
  log(`ingest: ${meta.title || src} (${text.length} chars)`)
}

// ---------- plan ----------
const topics = JSON.parse(read(path.join(ROOT, 'content', 'topics.json')))
const words = (s) => s.trim().split(/\s+/).filter(Boolean).length
const sentences = (s) => s.trim().split(/(?<=[.!?])\s+(?=[A-Z0-9"“(])/).filter(Boolean)

const numbersIn = (t) => new Set((t.match(/\d[\d,]*(?:\.\d+)?/g) || []).map((n) => String(Number(n.replace(/,/g, '')))))

function check(p, source) {
  const e = []
  const str = (v, max, where, optional) => {
    if (v === undefined && optional) return
    if (typeof v !== 'string' || !v.trim()) e.push(`${where}: missing text`)
    else if (v.length > max) e.push(`${where}: ${v.length} chars, max ${max}`)
  }
  const nums = numbersIn(source)
  const inSource = (v, where) => { if (typeof v !== 'number' || !Number.isFinite(v)) e.push(`${where}: must be a number`); else if (!nums.has(String(v))) e.push(`${where}: ${v} does not appear in the source text`) }
  str(p.title, 70, 'title'); str(p.caption, 220, 'caption'); str(p.footer, 40, 'footer', true)
  if (!STYLES.includes(p.style)) e.push(`style: must be one of ${STYLES.join(', ')}`)
  if (!Array.isArray(p.topics) || p.topics.length < 1 || p.topics.length > 2) e.push('topics: 1 or 2 slugs')
  else for (const t of p.topics) if (!topics.some((x) => x.slug === t)) e.push(`topics: unknown slug "${t}"`)
  const sc = Array.isArray(p.scenes) ? p.scenes : []
  if (sc.length < 5 || sc.length > 7) e.push(`scenes: ${sc.length}, need 5-7`)
  if (sc[0]?.type !== 'title') e.push('scenes[0] must be type "title"')
  if (sc.at(-1)?.type !== 'outro') e.push('last scene must be type "outro"')
  let total = 0
  sc.forEach((s, i) => {
    const w = `scenes[${i}]`
    str(s.narration, 400, `${w}.narration`); str(s.kicker, 32, `${w}.kicker`, true)
    if (typeof s.narration === 'string') {
      total += words(s.narration)
      const ss = sentences(s.narration)
      if (ss.length > 3) e.push(`${w}.narration: ${ss.length} sentences, max 3`)
      for (const x of ss) if (words(x) > 22) e.push(`${w}.narration: sentence of ${words(x)} words, max 22: "${x}"`)
    }
    switch (s.type) {
      case 'title': str(s.title, 70, `${w}.title`); str(s.subtitle, 140, `${w}.subtitle`, true); break
      case 'points':
        str(s.heading, 60, `${w}.heading`)
        if (!Array.isArray(s.items) || s.items.length < 2 || s.items.length > 4) e.push(`${w}.items: 2-4 items`)
        else s.items.forEach((x, j) => str(x, 80, `${w}.items[${j}]`))
        break
      case 'bars':
        str(s.heading, 60, `${w}.heading`); str(s.source, 80, `${w}.source`); str(s.unit, 8, `${w}.unit`, true)
        if (!Array.isArray(s.bars) || s.bars.length < 2 || s.bars.length > 6) e.push(`${w}.bars: 2-6 bars`)
        else s.bars.forEach((b, j) => { str(b.label, 26, `${w}.bars[${j}].label`); inSource(b.value, `${w}.bars[${j}].value`); str(b.display, 14, `${w}.bars[${j}].display`, true); if (b.value < 0) e.push(`${w}.bars[${j}].value: must be >= 0`) })
        break
      case 'stat': str(s.heading, 60, `${w}.heading`, true); inSource(s.value, `${w}.value`); str(s.display, 12, `${w}.display`, true); str(s.label, 90, `${w}.label`); str(s.source, 80, `${w}.source`); break
      case 'compare':
        str(s.heading, 60, `${w}.heading`)
        for (const side of ['left', 'right']) {
          const c = s[side]
          if (!c) { e.push(`${w}.${side}: missing`); continue }
          str(c.title, 30, `${w}.${side}.title`)
          if (!Array.isArray(c.lines) || c.lines.length < 1 || c.lines.length > 3) e.push(`${w}.${side}.lines: 1-3 lines`)
          else c.lines.forEach((l, j) => str(l, 60, `${w}.${side}.lines[${j}]`))
        }
        break
      case 'outro': str(s.takeaway, 90, `${w}.takeaway`); str(s.link, 60, `${w}.link`, true); break
      default: e.push(`${w}.type: unknown "${s.type}"`)
    }
  })
  if (total < 85 || total > 120) e.push(`narration: ${total} words in total, need 85-120 (about 35-55 s)`)
  return e
}

// Claude Code in headless mode (`claude -p`), signed in with the user's Claude account. ANTHROPIC_API_KEY is
// removed from its environment: when set, Claude Code bills that key instead of the login. No tools: the source is
// already in the prompt, and a short system prompt replaces Claude Code's long default one.
const SYSTEM = {
  brief: 'You read research papers and blog posts and write faithful two-page briefs of them for safetygram. Follow the instructions exactly.',
  plan: 'You plan short narrated explainer videos for safetygram. Follow the brief exactly and answer with the JSON it asks for.',
}
function claude(step, prompt) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env }
    delete env.ANTHROPIC_API_KEY
    const args = ['-p', '--output-format', 'json', '--no-session-persistence', '--model', MODEL,
      '--system-prompt', SYSTEM[step],
      // No tools, MCP servers or skills: their definitions add ~32k input tokens to every call (36k -> 4k).
      '--tools', '', '--strict-mcp-config', '--disable-slash-commands']
    const cc = spawn('claude', args, { env, cwd: JOB, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = '', err = ''
    cc.stdout.on('data', (d) => (out += d))
    cc.stderr.on('data', (d) => (err += d))
    const timer = setTimeout(() => cc.kill('SIGTERM'), 15 * 60_000)
    cc.on('error', (e) => { clearTimeout(timer); reject(new Error(`cannot run claude: ${e.message}`)) })
    cc.on('close', (code) => {
      clearTimeout(timer)
      let r
      try { r = JSON.parse(out) } catch { return reject(new Error(`claude exited ${code}: ${(err || out).slice(0, 300)}`)) }
      if (r.is_error) return reject(new Error(`claude: ${String(r.result).slice(0, 300)}`))
      const u = r.usage ?? {}
      // total_cost_usd is the API-price equivalent; on a Claude plan it counts toward usage limits, not a bill.
      log(`${step}: Claude Code, ${(r.duration_ms / 1000).toFixed(0)} s, tokens in ${u.input_tokens ?? '?'} (+cache read ${u.cache_read_input_tokens ?? 0}, write ${u.cache_creation_input_tokens ?? 0}), out ${u.output_tokens ?? '?'}, ~$${(r.total_cost_usd ?? 0).toFixed(3)} at API prices`)
      resolve(r.result)
    })
    cc.stdin.end(prompt)
  })
}
const jsonBlock = (t) => JSON.parse((t.match(/```json\s*([\s\S]*?)```/) || [, t])[1])

// One Claude step: ask, parse, check; problems go back with the last answer, 3 tries. If Claude Code can't run, the
// prompt is written to <step>.prompt.md and the harness stops, so an agent can write the step's file instead.
async function ask(step, prompt, parse, checkFn) {
  let msg = prompt
  for (let attempt = 1; attempt <= 3; attempt++) {
    let reply
    try { reply = await claude(step, msg) } catch (err) {
      fs.writeFileSync(J(`${step}.prompt.md`), prompt)
      die(`${step}: ${err.message}\nAgent mode: answer ${J(`${step}.prompt.md`)} by writing ${J(OUTPUTS[step][0])}, then rerun:\n  node harness.mjs --slug ${slug}`, 3)
    }
    let out, errs
    try { out = parse(reply); errs = checkFn(out) } catch (err) { errs = [`cannot read the answer: ${err.message}`] }
    if (!errs.length) { log(`${step}: ok on attempt ${attempt}`); return out }
    log(`${step} attempt ${attempt}: ${errs.length} problems: ${errs.slice(0, 3).join(' | ')}`)
    // Each call is a fresh session: resend the prompt with the last answer and what is wrong with it.
    msg = `${prompt}\n\n## Your previous answer\n\n${reply}\n\n## Fix these problems and answer again in full\n- ${errs.join('\n- ')}`
  }
  die(`${step}: still failing the checks after 3 attempts`)
}

// ---------- brief ----------
const BRIEF_SECTIONS = ['Abstract', 'Introduction', 'Methods', 'Results', 'Limitations']
function checkBrief(t, source) {
  const e = []
  BRIEF_SECTIONS.forEach((h, i) => { if (t.split(/^## /m)[i + 1]?.split('\n')[0].trim() !== h) e.push(`section ${i + 1} must be "## ${h}"`) })
  const n = words(t)
  if (n < 600 || n > 1500) e.push(`${n} words, need 800-1200 (about two pages)`)
  const nums = numbersIn(source)
  const missing = [...numbersIn(t)].filter((x) => !nums.has(x))
  if (missing.length) e.push(`numbers not in the source (use only numbers as the source writes them): ${missing.join(', ')}`)
  return e
}
const metaHead = () => {
  const m = JSON.parse(read(J('meta.json')))
  return [m.title && `# ${m.title}`, [m.paper?.authors && `${m.paper.authors} (${m.paper.year ?? ''})`, m.url].filter(Boolean).join(' · ')].filter(Boolean).join('\n\n')
}

async function brief() {
  // Jobs planned before this step existed keep their plan: no Claude call just to re-render or re-voice them.
  if (fs.existsSync(J('plan.json'))) return log('brief: skipped, plan.json already exists (use --from brief for a new brief and plan)')
  const source = read(J('source.md'))
  // ponytail: first 60k chars of the source (the body of most papers; LoRA's ends at 48k). Cut references or
  // appendices smartly if long papers lose their limitations section.
  const prompt = read(path.join(HERE, 'brief-prompt.md')).replace('{{SOURCE}}', `${metaHead()}\n\n${source.slice(0, 60_000)}`)
  const strip = (t) => t.trim().replace(/^```\w*\n([\s\S]*?)\n```$/, '$1').trim()
  const text = await ask('brief', prompt, strip, (t) => checkBrief(t, source))
  fs.writeFileSync(J('brief.md'), `${metaHead()}\n\n${text}\n`)
}

// ---------- plan ----------
async function plan() {
  const brief = read(J('brief.md'))
  if (fs.existsSync(J('plan.json'))) {
    const errs = check(JSON.parse(read(J('plan.json'))), brief)
    if (errs.length) die(`plan.json fails the checks:\n- ${errs.join('\n- ')}\nFix it and rerun.`)
    return log('plan: plan.json passes the checks')
  }
  const prompt = read(path.join(HERE, 'plan-prompt.md'))
    .replace('{{TOPICS}}', topics.map((t) => `- ${t.slug}: ${t.name} (${t.area})`).join('\n'))
    .replace('{{BRIEF}}', brief)
  const p = await ask('plan', prompt, jsonBlock, (p) => check(p, brief))
  if (req.style) p.style = req.style
  writeJSON(J('plan.json'), p)
}

// ---------- voice ----------
const probe = (f) => JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size:stream=codec_type,width,height', '-of', 'json', f], { encoding: 'utf8' }))

async function tts(text, file) {
  const r = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: 'cedar', input: text, response_format: 'wav',
      instructions: 'Clear, warm explainer voice. Brisk, even pace. Plain delivery, no drama.' }),
  })
  if (!r.ok) throw new Error(`OpenAI TTS ${r.status}: ${(await r.text()).slice(0, 200)}`)
  fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()))
}

async function voice() {
  if (!process.env.OPENAI_API_KEY) die('voice: set OPENAI_API_KEY')
  const p = JSON.parse(read(J('plan.json')))
  const timing = { scenes: [], sentences: [], total: 0 }
  const clips = []
  let t = 0.4
  for (const [i, s] of p.scenes.entries()) {
    const start = t
    for (const text of sentences(s.narration)) {
      const raw = J(`voice/${crypto.createHash('sha1').update('cedar|' + text).digest('hex').slice(0, 12)}.wav`)
      if (!fs.existsSync(raw)) await tts(text, raw) // cached: editing one line only re-voices that line
      // Trim the silence TTS pads around each clip, then speed up a little (TTS reads ~2.4 words/s; ~2.7 reads better).
      const file = raw.replace(/\.wav$/, `.x${TEMPO}.wav`)
      if (!fs.existsSync(file)) execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', raw, '-af', `silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse,atempo=${TEMPO}`, file])
      const dur = Number(probe(file).format.duration)
      timing.sentences.push({ text, start: t, end: t + dur, scene: i })
      clips.push({ file, start: t })
      t += dur + 0.22
    }
    timing.scenes.push({ start, end: t - 0.22 })
    t += 0.45
  }
  timing.total = Number((t + 0.6).toFixed(2))
  // Lay every sentence at its start time on one track.
  const inputs = clips.flatMap((c) => ['-i', c.file])
  const chains = clips.map((c, i) => `[${i}:a]aresample=48000,aformat=channel_layouts=mono,adelay=${Math.round(c.start * 1000)}:all=1[a${i}]`)
  const filter = `${chains.join(';')};${clips.map((_, i) => `[a${i}]`).join('')}amix=inputs=${clips.length}:normalize=0,apad,atrim=0:${timing.total}[out]`
  execFileSync('ffmpeg', ['-y', '-v', 'error', ...inputs, '-filter_complex', filter, '-map', '[out]', '-c:a', 'pcm_s16le', J('voice.wav')])
  writeJSON(J('timing.json'), timing)
  log(`voice: ${timing.sentences.length} sentences, ${timing.total.toFixed(1)} s`)
}

// ---------- render ----------
async function render() {
  const p = JSON.parse(read(J('plan.json')))
  const timing = JSON.parse(read(J('timing.json')))
  const style = req.style || p.style || 'distill'
  const css = (f) => 'file://' + path.join(ROOT, 'explainers', f)
  if (style !== 'distill' && !fs.existsSync(path.join(ROOT, 'explainers', 'styles', style + '.css'))) die(`render: explainers/styles/${style}.css is missing`)
  const safe = (v) => JSON.stringify(v).replace(/</g, '\\u003c')
  const html = read(path.join(HERE, 'player.html'))
    .replace('{{BASE_CSS}}', css('base.css'))
    .replace('{{STYLE_CLASS}}', `st-${style}`)
    .replace('{{STYLE_LINK}}', style === 'distill' ? '' : `<link rel="stylesheet" href="${css(`styles/${style}.css`)}">`)
    .replace('{{PLAN}}', () => safe(p))
    .replace('{{TIMING}}', () => safe(timing))
  fs.writeFileSync(J('video.html'), html)

  const { chromium } = createRequire(import.meta.url)('playwright')
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {})
  try {
    const page = await browser.newPage({ viewport: { width: 1080, height: 1350 } })
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.goto('file://' + J('video.html'))
    await page.evaluate(() => document.fonts.ready)
    if (errors.length) die(`render: player error: ${errors[0]}`)
    const over = (await page.evaluate(() => window.overflow())).flatMap((o, i) => (o ? [i] : []))
    if (over.length) die(`render: text overflows the frame in scene(s) ${over.join(', ')}: shorten them in plan.json, then rerun with --from voice`)
    await page.evaluate((t) => window.seek(t), timing.scenes[0].end + 0.5)
    await page.screenshot({ path: J('poster.png') })

    const tmp = J('video.tmp.mp4')
    const ff = spawn('ffmpeg', ['-y', '-v', 'error', '-f', 'image2pipe', '-framerate', String(FPS), '-c:v', 'mjpeg', '-i', '-', '-i', J('voice.wav'),
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '22', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-shortest', '-movflags', '+faststart', tmp],
    { stdio: ['pipe', 'inherit', 'inherit'] })
    const done = new Promise((res, rej) => ff.on('close', (c) => (c === 0 ? res() : rej(new Error(`ffmpeg exited ${c}`)))))
    const n = Math.ceil(timing.total * FPS)
    for (let f = 0; f < n; f++) {
      await page.evaluate((t) => window.seek(t), f / FPS)
      const jpg = await page.screenshot({ type: 'jpeg', quality: 92 })
      if (!ff.stdin.write(jpg)) await new Promise((r) => ff.stdin.once('drain', r))
      if (f % 300 === 0) log(`render: frame ${f}/${n}`)
    }
    ff.stdin.end()
    await done
    fs.renameSync(tmp, J('video.mp4')) // only a finished file counts as this step's output
    log(`render: ${n} frames, style ${style}`)
  } finally {
    await browser.close()
  }
}

// ---------- qa ----------
function qa() {
  const info = probe(J('video.mp4'))
  const v = info.streams.find((s) => s.codec_type === 'video')
  const dur = Number(info.format.duration)
  const mb = Number(info.format.size) / 1e6
  const errs = []
  if (dur < 20 || dur > 60) errs.push(`duration ${dur.toFixed(1)} s, need 20-60: change the narration length`)
  if (mb > 8) errs.push(`size ${mb.toFixed(1)} MB, max 8`)
  if (v?.width !== 1080 || v?.height !== 1350) errs.push(`frame ${v?.width}x${v?.height}, need 1080x1350`)
  if (!info.streams.some((s) => s.codec_type === 'audio')) errs.push('no audio track')
  if (errs.length) die(`qa:\n- ${errs.join('\n- ')}`)
  writeJSON(J('qa.json'), { duration_s: Number(dur.toFixed(2)), size_mb: Number(mb.toFixed(2)), width: v.width, height: v.height })
  log(`qa: ${dur.toFixed(1)} s, ${mb.toFixed(1)} MB, 1080x1350, audio ok`)
}

// ---------- publish ----------
function publish() {
  const p = JSON.parse(read(J('plan.json')))
  const meta = JSON.parse(read(J('meta.json')))
  const q = JSON.parse(read(J('qa.json')))
  // Never overwrite a carousel: a video of an existing post goes next to it as <slug>-video.
  let out = slug
  const existing = path.join(ROOT, 'content', out, 'post.json')
  if (fs.existsSync(existing) && JSON.parse(read(existing)).kind !== 'video') out = `${slug}-video`
  const dir = path.join(ROOT, 'content', out)
  fs.mkdirSync(dir, { recursive: true })
  fs.copyFileSync(J('video.mp4'), path.join(dir, 'video.mp4'))
  fs.copyFileSync(J('poster.png'), path.join(dir, 'poster.png'))
  const post = { kind: 'video', title: p.title, caption: p.caption, topics: p.topics, published_at: req.date || new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    video: 'video.mp4', poster: 'poster.png', duration_s: Math.round(q.duration_s) }
  if (meta.paper?.authors) post.paper = meta.paper
  writeJSON(path.join(dir, 'post.json'), post)
  log(`publish: content/${out}/ written. Copy it into safety-gram/content/ and run \`make seed\` to show it in the app.`)
}

// ---------- run ----------
const run = { ingest, brief, plan, voice, render, qa, publish }
for (const step of STEPS) {
  if (step === 'publish' && !opt.publish) { log(`done: ${J('video.mp4')} (add --publish to put it in content/)`); break }
  if (OUTPUTS[step].length && OUTPUTS[step].every((f) => fs.existsSync(J(f)))) { if (step !== 'plan') { log(`${step}: done already`); continue } }
  if (step === 'plan' && !fs.existsSync(J('brief.md')) && fs.existsSync(J('plan.json'))) { log('plan: kept (planned before the brief step)'); continue }
  await run[step]()
}
