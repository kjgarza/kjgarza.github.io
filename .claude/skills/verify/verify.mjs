#!/usr/bin/env node
// verify driver for this Eleventy site. contract.mjs reads states.md, picks the rows and writes
// report.md; this file builds both themes from a scratch copy of the sources, renders the CV PDF
// as the deploy step does, serves the result, and drives each row in a fresh browser context.
//
//   node .claude/skills/verify/verify.mjs [--quick] [--slug <name>] [--only <text>] [--doctor]

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { CouldNotRun, runRows } from './contract.mjs'

const skillDir = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(skillDir, '../../..')
const PORT = 5299 // not the dev server's port, so a server the user left running is never driven
const BASE = `http://127.0.0.1:${PORT}`
const THEMES = ['accent', 'editorial']
const WIDTHS = [{ name: '390', width: 390, height: 844 }, { name: '1280', width: 1280, height: 900 }]
const STANDIN = 'stand-in: local static server for GitHub Pages, external requests blocked'

// What the pages should list comes from the site's own data files, so new content needs no edit here.
const require = createRequire(import.meta.url)
const data = (name) => require(path.join(root, 'src/_data', `${name}.js`))

// ---- build and serve -----------------------------------------------------------------------

let work // scratch copy of the sources; nothing is written into the checkout but .verify/
let browser
let theme = 'accent' // the build the server is serving; rows run one at a time
const buildErrors = {}
let pdfError = null

const env = (extra) => ({ PATH: [path.dirname(process.execPath), process.env.PATH].join(path.delimiter), HOME: path.join(work, 'home'), ...extra })
const run = (args, extra) => execFileSync(process.execPath, args, { cwd: work, env: env(extra), stdio: ['ignore', 'pipe', 'pipe'], timeout: 120000 }).toString()
const failure = (e) => {
  const out = `${e.stdout ?? ''}\n${e.stderr ?? ''}`.trim()
  return out.split('\n').find((l) => /error|unknown/i.test(l))?.trim() ?? String(e.message).split('\n')[0]
}
const eleventy = (name) => run(['node_modules/@11ty/eleventy/cmd.cjs', '--quiet', `--output=out-${name}`], { SITE_THEME: name })

/** Tracked and untracked-but-not-ignored files: what a CI checkout would build. */
function copySources() {
  work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-site-')))
  process.on('exit', () => fs.rmSync(work, { recursive: true, force: true }))
  const files = execFileSync('git', ['ls-files', '-z', '-co', '--exclude-standard'], { cwd: root, maxBuffer: 64 * 1024 * 1024 }).toString().split('\0')
  for (const file of files) {
    if (!file || file.startsWith('.claude/') || file.startsWith('.agents/')) continue
    const from = path.join(root, file)
    if (!fs.existsSync(from) || fs.statSync(from).isDirectory()) continue
    fs.mkdirSync(path.dirname(path.join(work, file)), { recursive: true })
    fs.copyFileSync(from, path.join(work, file))
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(work, 'node_modules'))
  fs.mkdirSync(path.join(work, 'home'))
}

/** A Chrome for scripts/cv-to-pdf.js: CHROME_PATH, or the headless shell Playwright installed. */
function chromeForPdf() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  const full = chromium.executablePath() // .../ms-playwright/chromium-<rev>/...
  const cache = full.split(`${path.sep}chromium-`)[0]
  const rev = full.match(/chromium-(\d+)/)?.[1]
  const dir = path.join(cache, `chromium_headless_shell-${rev}`)
  if (!fs.existsSync(dir)) return full
  const hit = fs.readdirSync(dir, { recursive: true }).find((f) => /(^|\/)(chrome-headless-shell|headless_shell)$/.test(f))
  return hit ? path.join(dir, hit) : full
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.pdf': 'application/pdf', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8' }

/** As GitHub Pages serves: directory index, slash redirect, 404.html for anything missing. */
function serve(req, res) {
  const url = new URL(req.url, BASE)
  let pathname
  try { pathname = decodeURIComponent(url.pathname) } catch { pathname = '/nope' }
  // Eleventy's image shortcode writes to ./_site/img whatever --output says.
  const base = path.join(work, pathname.startsWith('/img/') ? '_site' : `out-${theme}`)
  let file = path.join(base, pathname)
  if (!file.startsWith(base)) file = path.join(base, 'nope')
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
    if (!pathname.endsWith('/')) return res.writeHead(301, { location: `${pathname}/${url.search}` }).end()
    file = path.join(file, 'index.html')
  }
  let status = 200
  if (!fs.existsSync(file)) { status = 404; file = path.join(work, `out-${theme}`, '404.html') }
  if (!fs.existsSync(file)) return res.writeHead(404).end('not built')
  res.writeHead(status, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' })
  res.end(fs.readFileSync(file))
}

async function setup() {
  if (await fetch(BASE, { signal: AbortSignal.timeout(2000) }).then(() => true, () => false)) throw new CouldNotRun(`port ${PORT} already answers`)
  if (!fs.existsSync(path.join(root, 'node_modules/@11ty/eleventy/cmd.cjs'))) throw new CouldNotRun('run `bun install --frozen-lockfile` first')
  copySources()
  // A build that breaks is the app failing: the rows that need it fail, rather than "could not run".
  for (const name of THEMES) {
    try {
      eleventy(name)
    } catch (e) {
      buildErrors[name] = failure(e)
      continue
    }
    try { // the deploy workflow's "Render CV PDF" step
      run(['scripts/cv-to-pdf.js', 'src/_data/cv.js', `out-${name}/cv/kristian-garza-cv.pdf`], { CHROME_PATH: chromeForPdf() })
    } catch (e) {
      pdfError = failure(e)
    }
  }
  const broken = Object.entries(buildErrors)[0]
  if (broken && process.argv.includes('--doctor')) throw new CouldNotRun(`the ${broken[0]} build failed: ${broken[1]}`)
  const server = http.createServer(serve)
  await new Promise((resolve, reject) => server.once('error', reject).listen(PORT, '127.0.0.1', resolve))
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130))
  browser = await chromium.launch()
  return async () => { await browser.close(); server.close() }
}

const use = (name) => {
  if (buildErrors[name]) throw new Error(`the ${name} build failed: ${buildErrors[name]}`)
  theme = name
}

// ---- page helpers ----------------------------------------------------------------------------

const ok = (cond, message) => { if (!cond) throw new Error(message) }
const same = (got, want, what) => ok(JSON.stringify(got) === JSON.stringify(want), `${what}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`)
const squash = (s) => s.replace(/\s+/g, ' ').trim()
const texts = async (page, selector) => (await page.locator(selector).allTextContents()).map(squash)
const pathOf = (page) => new URL(page.url()).pathname
const wide = (page) => page.viewportSize().width >= 640

async function open(page, url, status = 200) {
  const res = await page.goto(BASE + url)
  same(res.status(), status, `status of ${url}`)
  return res
}

/** The nav a user has at this width: the bar, or the drawer behind the menu button. */
async function navTo(page, name, expected) {
  if (!wide(page)) await page.click('#burger-btn')
  await page.locator(wide(page) ? '#main-nav a' : '#mobile-menu a').filter({ hasText: name }).first().click()
  await page.waitForURL((u) => u.pathname === expected)
}

async function scrollThrough(page) {
  await page.evaluate(async () => {
    document.documentElement.style.scrollBehavior = 'auto'
    for (let y = 0; y < document.documentElement.scrollHeight; y += innerHeight / 2) {
      scrollTo(0, y)
      await new Promise((r) => setTimeout(r, 40))
    }
    scrollTo(0, document.documentElement.scrollHeight)
  })
}

const linked = new Map()

/** What every HTML page must hold: images load, internal links resolve, sections are not left hidden. */
async function healthy(page) {
  await scrollThrough(page)
  await page.waitForLoadState('load')
  const hidden = () => page.evaluate(() => document.documentElement.classList.contains('reveal-ready') ? document.querySelectorAll('[data-reveal]:not(.is-revealed)').length : 0)
  for (let i = 0; i < 20 && (await hidden()); i++) await page.waitForTimeout(100)
  same(await hidden(), 0, 'sections still hidden after scrolling')
  const broken = await page.evaluate(async () => {
    const out = []
    for (const img of document.images) {
      if (!img.getClientRects().length) continue // not shown at this width
      img.loading = 'eager' // a lazy image off to the side (the logo banner) would never start
      if (!img.complete) await new Promise((r) => { img.onload = img.onerror = r; setTimeout(r, 5000) })
      if (!img.naturalWidth) out.push(img.currentSrc || img.src)
    }
    return out
  })
  ok(!broken.length, `broken image: ${broken[0]}`)
  const links = await page.locator('a[href^="/"]:not([href^="//"])').evaluateAll((as) => [...new Set(as.map((a) => a.getAttribute('href').split('#')[0]).filter(Boolean))])
  for (const href of links) {
    const key = `${theme} ${href}`
    if (!linked.has(key)) linked.set(key, page.request.get(BASE + href).then((r) => r.ok()))
    ok(await linked.get(key), `dead link: ${href}`)
  }
  await page.evaluate(() => scrollTo(0, 0))
}

/** A themed page: the right build, one H1, healthy. */
async function themed(page, name, h1) {
  same(await page.locator('html').getAttribute('data-site-theme'), name, 'theme on <html>')
  if (h1 !== undefined) same(await texts(page, 'h1'), [h1], 'H1')
  await healthy(page)
}

// ---- row runner ------------------------------------------------------------------------------

/** Jump fades to their end before a shot. Added after the row's checks, so it cannot help them pass. */
const settle = async (page) => {
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation-duration:0s!important;animation-delay:0s!important}' })
  await page.waitForTimeout(100)
}

async function shoot(page, outDir, file, shots) {
  await settle(page)
  await page.screenshot({ path: path.join(outDir, `${file}.png`) })
  shots.push(`${file}.png`)
  if (await page.evaluate(() => document.documentElement.scrollHeight > innerHeight + 8)) {
    await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight))
    await page.waitForTimeout(150)
    await page.screenshot({ path: path.join(outDir, `${file}.end.png`) })
    shots.push(`${file}.end.png`)
  }
}

/** One browser row at the given widths. Fails on page errors and on any local response of 400 or more. */
const browse = (id, name, drive, { widths = WIDTHS, status404 = false } = {}) => async (outDir) => {
  use(name)
  const failures = []
  const shots = (await Promise.all(widths.map(async (w) => {
    const shots = []
    const context = await browser.newContext({ viewport: { width: w.width, height: w.height }, locale: 'en-GB', acceptDownloads: true })
    context.setDefaultTimeout(8000)
    await context.route((url) => url.origin !== BASE && url.protocol.startsWith('http'), (route) => route.abort())
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(`page error: ${e.message}`))
    page.on('response', (r) => {
      // status404: the row asks for a missing page on purpose, so only that document may be 404.
      if (r.url().startsWith(BASE) && r.status() >= 400 && !(status404 && r.request().resourceType() === 'document')) errors.push(`${r.status()} for ${new URL(r.url()).pathname}`)
    })
    try {
      // snap: a picture of a page the row passes through, before it moves on
      await drive(page, async (label) => {
        await page.evaluate(() => scrollTo(0, 0))
        await page.screenshot({ path: path.join(outDir, `${id}.${w.name}.${label}.png`), animations: 'disabled' })
        shots.push(`${id}.${w.name}.${label}.png`)
      })
      ok(!errors.length, errors[0])
    } catch (e) {
      failures.push(`at ${w.name}px: ${String(e.message ?? e).split('\n')[0]}`)
    }
    try {
      await shoot(page, outDir, `${id}.${w.name}`, shots)
    } catch (e) {
      failures.push(`at ${w.name}px: no screenshot: ${String(e.message ?? e).split('\n')[0]}`)
    }
    await context.close()
    return shots
  }))).flat()
  if (failures.length) throw new Error(failures.join('; '))
  return `${shots.join(', ')}; ${STANDIN}`
}

// ---- rows ------------------------------------------------------------------------------------

const caseStudies = () => fs.readdirSync(path.join(root, 'src/work')).filter((f) => f.endsWith('.md')).map((f) => {
  const source = fs.readFileSync(path.join(root, 'src/work', f), 'utf8')
  const front = source.split(/^---$/m)[1] ?? ''
  const field = (key) => front.match(new RegExp(`^${key}:\\s*(.+?)\\s*$`, 'm'))?.[1].replace(/^(["'])(.*)\1$/, '$2')
  const body = source.split(/^---$/m).slice(2).join('---')
  // A sentence of plain prose from the body, to tell whether the text reached a page.
  const sample = body.split('\n').map((l) => l.trim()).find((l) => /^[A-Za-z][^<>{}[\]*_`&"']{60,}$/.test(l))
  const hero = field('heroImage')
  return { slug: f.slice(0, -3), url: field('permalink'), title: field('title'), gated: field('passwordProtected') === 'true', summary: /^publicSummary:/m.test(front), sample, hero: Boolean(hero && fs.existsSync(path.join(root, 'src', hero))) }
})

const drivers = {}

for (const t of THEMES) {
  const row = (id, drive, options) => { drivers[`${id}.${t}`] = browse(`${id}.${t}`, t, drive, options) }

  row('home', async (page) => {
    await open(page, '/')
    const h1 = await texts(page, 'h1')
    ok(h1.length === 1 && (t === 'editorial' ? h1[0] === data('site').author.name : h1[0].startsWith('Solving complex problems')), `unexpected H1 ${JSON.stringify(h1)}`)
    same(await texts(page, 'main h2'), ['About', 'Worked with', 'Case studies', "Useful things I've built", 'Technology Radar', 'Publications',
      ...(data('talks').length ? ['Talks'] : []), ...(data('awards').length ? ['Awards & affiliations'] : []), 'Get in touch'], 'section headings')
    for (const item of data('work').filter((w) => w.featured)) ok(await page.locator(`#work a[href="${item.link}/"]`).count(), `no case-study link to ${item.link}/`)
    await themed(page, t)
  })

  row('work', async (page) => {
    await open(page, '/')
    await navTo(page, 'Work', '/work/')
    same(await texts(page, 'main h2'), data('work').filter((w) => w.featured).map((w) => squash(w.title)), 'work items')
    await themed(page, t, 'Work')
  })

  row('tools', async (page) => {
    await open(page, '/')
    await navTo(page, 'Tools', '/tools/')
    same((await texts(page, 'main h2')).map((s) => s.replace(/ ↗$/, '')), data('tools').map((x) => squash(x.name)), 'tools')
    for (const tool of data('tools')) ok(await page.locator(`main a[href="${tool.link}"]`).count(), `no link to ${tool.name}`)
    await themed(page, t, 'Tools')
  })

  row('publications', async (page) => {
    await open(page, '/')
    await navTo(page, 'Publications', '/publications/')
    same(await texts(page, 'main h3').then((l) => l.length), data('publications').length, 'publication count')
    for (const pub of data('publications')) ok(await page.locator(`main a[href="${pub.id}"]`).count(), `no link to ${pub.id}`)
    await themed(page, t, 'Publications')
  })

  row('playground', async (page) => {
    await open(page, '/playground/')
    same((await texts(page, 'main h2')).map((s) => s.toLowerCase()), ['coming soon'], 'entries')
    await themed(page, t, 'Playground')
  })

  row('notfound', async (page, snap) => {
    await open(page, '/no-such-page/', 404)
    await themed(page, t, 'Page not found')
    await snap('missing')
    await page.locator('main a[href="/"]').click()
    await page.waitForURL((u) => u.pathname === '/')
  }, { status404: true })

  row('case.public', async (page, snap) => {
    const studies = caseStudies().filter((s) => !s.gated)
    ok(studies.length, 'no open case study found')
    for (const study of studies) {
      await open(page, '/work/')
      const listed = data('work').some((w) => w.featured && w.status === 'published' && `${w.link.replace(/\/$/, '')}/` === study.url)
      if (listed) await page.locator(`main a[href="${study.url}"], main a[href="${study.url.replace(/\/$/, '')}"]`).first().click()
      else await open(page, study.url)
      await page.waitForURL((u) => u.pathname === study.url)
      same(await texts(page, 'h1.cs-title'), [squash(study.title)], `title of ${study.slug}`)
      if (study.hero) ok(await page.locator('.cs-hero img').count(), `${study.slug}: no hero image`)
      ok(study.sample && squash(await page.locator('.cs-prose').innerText()).includes(squash(study.sample)), `${study.slug}: case text missing`)
      await themed(page, t)
      await snap(study.slug)
      await page.getByRole('link', { name: 'Back' }).click()
      await page.waitForURL((u) => u.pathname === '/work/')
    }
  })

  row('case.gated', async (page, snap) => {
    const studies = caseStudies().filter((s) => s.gated)
    ok(studies.length, 'no protected case study found')
    for (const study of studies) {
      ok(study.sample, `${study.slug}: no plain sentence found to look for, so the gate cannot be checked`)
      await open(page, study.url)
      same(await texts(page, 'h1.cs-title'), [squash(study.title)], `title of ${study.slug}`)
      if (study.hero) ok(await page.locator('.cs-hero img').count(), `${study.slug}: no hero image`)
      await themed(page, t)
      await page.fill('#Password', 'a-guess')
      await Promise.all([page.waitForNavigation(), page.click('.cs-password-gate button[type="submit"]')])
      same(pathOf(page), study.url, 'page after submitting')
      ok(await page.locator('.cs-password-gate').isVisible(), `${study.slug}: the gate is gone after submitting`)
      ok(!squash(await page.content()).includes(squash(study.sample)), `${study.slug}: protected text is in the page`)
      await snap(study.slug)
    }
  })

  row('menu', async (page) => {
    await open(page, '/')
    const menu = page.locator('#mobile-menu')
    await page.click('#burger-btn')
    await menu.waitFor({ state: 'visible' })
    same(await texts(page, '#mobile-menu nav a'), data('navigation').map((n) => n.name), 'drawer items')
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
    same(await page.locator('#burger-btn').getAttribute('aria-expanded'), 'false', 'aria-expanded after Escape')
    await navTo(page, 'Publications', '/publications/')
    await page.click('#burger-btn')
    await menu.waitFor({ state: 'visible' }) // the shot shows the open drawer with the current page marked
    await page.waitForTimeout(400)
  }, { widths: WIDTHS.slice(0, 1) })
}

drivers['cv.page'] = browse('cv.page', 'accent', async (page) => {
  await open(page, '/')
  await navTo(page, 'CV', '/cv/')
  same((await texts(page, '.cv-name'))[0]?.toLowerCase(), data('cv').name.toLowerCase(), 'name on the sheet')
  ok(await page.locator(`a[href="${data('site').cvPdf}"]`).isVisible(), 'no Download PDF link')
  await healthy(page)
  await page.locator('.cv-back-link').click()
  await page.waitForURL((u) => u.pathname === '/')
  await open(page, '/cv/') // back to the sheet for the screenshot
})

drivers['cv.old-link'] = browse('cv.old-link', 'accent', async (page) => {
  await page.goto(`${BASE}/cv/?v=retired`)
  await page.waitForURL((u) => u.pathname === '/cv/retired/')
  await page.getByRole('heading', { name: 'Page not found' }).waitFor()
}, { status404: true })

drivers['cv.pdf'] = async (outDir) => {
  use('accent')
  ok(!pdfError, `scripts/cv-to-pdf.js failed: ${pdfError}`)
  const context = await browser.newContext({ acceptDownloads: true })
  await context.route((url) => url.origin !== BASE && url.protocol.startsWith('http'), (route) => route.abort())
  try {
    const page = await context.newPage()
    await open(page, '/')
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 8000 }), page.getByRole('link', { name: 'Download CV (PDF)' }).click()])
    const file = path.join(outDir, 'cv.pdf.download.pdf')
    await download.saveAs(file)
    const bytes = fs.readFileSync(file)
    same(bytes.subarray(0, 5).toString(), '%PDF-', 'file header')
    const pages = Math.max(0, ...[...bytes.toString('latin1').matchAll(/\/Count\s+(\d+)/g)].map((m) => Number(m[1])))
    ok(pages >= 1 && pages <= 2, `${pages} pages, expected 1 or 2`)
    return `cv.pdf.download.pdf (${pages} pages, ${bytes.length} bytes), rendered as the deploy step does; ${STANDIN}`
  } finally {
    await context.close()
  }
}

async function get(url) {
  const res = await fetch(BASE + url)
  ok(res.ok, `${res.status} for ${url}`)
  return res.text()
}

drivers['agents.files'] = async (outDir) => {
  use('accent')
  const studies = caseStudies()
  const { url: siteUrl } = data('site')
  const sitemap = await get('/sitemap.xml')
  const urls = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => new URL(m[1]).pathname)
  ok(urls.includes('/') && urls.includes('/work/'), `sitemap lacks / or /work/: ${urls.join(' ')}`)
  for (const u of urls) await get(u)
  for (const s of studies) same(urls.includes(s.url), !s.gated || s.summary, `${s.slug} listed in the sitemap`)
  ok((await get('/robots.txt')).includes(`Sitemap: ${siteUrl}sitemap.xml`), 'robots.txt does not name the sitemap')
  const llms = await get('/llms.txt')
  const full = await get('/llms-full.txt')
  for (const s of studies) {
    ok(llms.includes(s.title) && full.includes(s.title), `llms files do not list ${s.slug}`)
    if (s.gated) {
      ok(s.sample && !(llms + full).includes(s.sample), `llms files hold protected text of ${s.slug}`)
      same((await fetch(`${BASE}${s.url}index.md`)).status, 404, `markdown mirror of protected ${s.slug}`)
    } else {
      ok(s.sample && full.includes(s.sample), `llms-full.txt lacks the text of ${s.slug}`)
      ok((await get(`${s.url}index.md`)).includes(s.sample), `markdown mirror of ${s.slug} lacks its text`)
    }
  }
  const files = { 'sitemap.xml': sitemap, 'llms.txt': llms }
  for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(outDir, name), body)
  return `${urls.length} sitemap URLs resolve, ${studies.length} case studies checked; ${Object.keys(files).join(', ')}; ${STANDIN}`
}

drivers['api.data'] = async (outDir) => {
  use('accent')
  const body = await get('/api/data.json')
  JSON.parse(body)
  fs.writeFileSync(path.join(outDir, 'api.data.json'), body)
  return `api.data.json (${body.length} bytes); ${STANDIN}`
}

drivers['build.unknown-theme'] = async (outDir) => {
  let output = ''
  try {
    eleventy('nope')
  } catch (e) {
    output = `${e.stdout ?? ''}${e.stderr ?? ''}`
  }
  ok(output, 'the build succeeded with SITE_THEME=nope')
  const line = output.split('\n').find((l) => l.includes('Unknown SITE_THEME'))
  ok(line, 'the build failed, but not with the unknown-theme message')
  fs.writeFileSync(path.join(outDir, 'build.unknown-theme.txt'), output)
  return line.replace(/^.*?Unknown/, 'Unknown').trim()
}

process.exit(await runRows({ root, skillDir, drivers, args: process.argv.slice(2), setup }))
