import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  PRERENDER_ATTR,
  injectLandingPrerender,
  renderStaticLanding,
} from '../scripts/prerender.mjs'
import {
  LANDING_ABOUT,
  LANDING_HERO,
  SANDBOX_COPY,
  SEO_FAQ,
  SEO_FEATURES,
  SEO_STEPS,
  WELCOME_BULLETS,
  WELCOME_FEATURES_TITLE,
} from '../src/landingContent.js'
import { SANDBOX_POSTER_URL } from '../src/sandboxModel.js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('static landing prerender contains all landing SEO content', () => {
  const html = renderStaticLanding()
  assert.ok(html.includes(PRERENDER_ATTR))
  for (const text of [
    LANDING_HERO.kicker,
    LANDING_HERO.title,
    LANDING_HERO.tagline,
    LANDING_HERO.description,
    LANDING_HERO.loginCta,
    LANDING_HERO.registerCta,
    LANDING_HERO.demoCta,
    WELCOME_FEATURES_TITLE,
    LANDING_ABOUT.kicker,
    LANDING_ABOUT.title,
    LANDING_ABOUT.text,
    SANDBOX_COPY.kicker,
    SANDBOX_COPY.text,
    SANDBOX_COPY.demo3dLabel,
    SANDBOX_COPY.demoStrictLabel,
  ]) {
    assert.ok(html.includes(text), `missing text: ${text}`)
  }
  for (const bullet of WELCOME_BULLETS) assert.ok(html.includes(bullet), `missing bullet: ${bullet}`)
  for (const feature of SEO_FEATURES) {
    assert.ok(html.includes(feature.title), `missing feature title: ${feature.title}`)
    assert.ok(html.includes(feature.text), `missing feature text: ${feature.title}`)
  }
  for (const step of SEO_STEPS) {
    assert.ok(html.includes(step.title), `missing step title: ${step.title}`)
    assert.ok(html.includes(step.text), `missing step text: ${step.title}`)
  }
  for (const item of SEO_FAQ) {
    assert.ok(html.includes(item.question), `missing FAQ question: ${item.question}`)
    assert.ok(html.includes(item.answer), `missing FAQ answer: ${item.question}`)
  }
  assert.ok(html.includes(`src="${SANDBOX_POSTER_URL}"`))
  assert.ok(html.includes('href="/v/demo-link"'))
  assert.ok(html.includes('href="/v/demo-strict"'))
  assert.equal((html.match(/<h1\b/g) || []).length, 1, 'static landing must have exactly one h1')
  assert.equal((html.match(/<details\b/g) || []).length, SEO_FAQ.length)
})

test('prerender markup is CSP-safe (no inline styles, scripts or event handlers)', () => {
  const html = renderStaticLanding()
  assert.equal(/<style\b/i.test(html), false, 'no inline <style> allowed under style-src self')
  assert.equal(/<script\b/i.test(html), false, 'no inline <script> allowed')
  assert.equal(/\sstyle\s*=/i.test(html), false, 'no style="" attributes allowed')
  assert.equal(/\son[a-z]+\s*=/i.test(html), false, 'no inline event handlers allowed')
})

test('injectLandingPrerender inserts markup into empty root and keeps the rest of the document', () => {
  const template = '<!doctype html><html><head><title>x</title></head><body><div id="root"></div><script type="module" src="/a.js"></script></body></html>'
  const injected = injectLandingPrerender(template)
  assert.ok(injected.includes(`<div id="root">`))
  assert.ok(injected.includes(PRERENDER_ATTR))
  assert.ok(injected.includes('<script type="module" src="/a.js"></script>'))
  assert.ok(injected.includes('<title>x</title>'))
  assert.throws(() => injectLandingPrerender('<html><body><div id="root"><p>busy</p></div></body></html>'), /root/)
  assert.throws(() => injectLandingPrerender('<html><body></body></html>'), /root/)
})

test('FAQ JSON-LD in index.html stays in sync with landing content', () => {
  const source = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8')
  const match = source.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)
  assert.ok(match, 'index.html must contain JSON-LD')
  const graph = JSON.parse(match[1])['@graph']
  const faqPage = graph.find((item) => item['@type'] === 'FAQPage')
  assert.ok(faqPage, 'JSON-LD must include FAQPage')
  const fromJsonLd = faqPage.mainEntity.map((item) => [item.name, item.acceptedAnswer.text])
  const fromContent = SEO_FAQ.map((item) => [item.question, item.answer])
  assert.deepEqual(fromJsonLd, fromContent)
})

test('built dist/index.html (when present) contains prerendered landing content', () => {
  const distPath = path.join(ROOT, 'dist', 'index.html')
  if (!fs.existsSync(distPath)) return
  const html = fs.readFileSync(distPath, 'utf8')
  assert.ok(html.includes(PRERENDER_ATTR), 'dist/index.html must contain prerendered landing markup')
  assert.ok(html.includes('Что умеет JewelCast'))
  assert.ok(html.includes(SEO_FAQ[0].question))
  assert.ok(html.includes(SEO_FAQ[0].answer))
  assert.equal((html.match(/<h1\b/g) || []).length, 1, 'built landing must have a single h1')
  assert.ok(html.includes('<div id="root">'))
  assert.match(html, /<script type="module"[^>]*\bsrc="\/assets\/[^"]+\.js"/)
  // Внешний CSS/JS через self, единственный инлайновый скрипт — JSON-LD (его хеш даёт CSP).
  assert.equal(/\sstyle\s*=/i.test(html), false, 'built index.html must not contain style="" attributes')
  assert.equal(/<style\b/i.test(html), false, 'built index.html must not contain inline <style>')
  const inlineScripts = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
  assert.equal(inlineScripts.length, 1, 'only JSON-LD inline script is allowed')
  assert.match(inlineScripts[0][0], /application\/ld\+json/)
})
