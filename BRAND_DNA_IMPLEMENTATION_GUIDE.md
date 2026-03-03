# Brand DNA Website Scraper - Implementation Guide

This document is a shareable implementation spec for reproducing the same Website Brand DNA extraction behavior in another project with Cursor.

Use this as the **single source of truth** for implementation targets, output contract, extraction order, fallback behavior, and smoke tests.

---

## 1) Objective

Given a website URL, produce deterministic server-side Brand DNA JSON with:

- `identity`: brand name, tagline, domain
- `platform`: `shopify | tiendanube | pretienda | custom`, confidence, hints
- `logos`: ranked URLs with kind and score
- `fonts`: families, primary/secondary, weights
- `palette`: hex list, primary/secondary/accent, neutrals, sources
- `uiSignals`: CTA/button/spacing/radius/shadow density hints
- `textSamples`: title/description/h1/hero/nav text
- `semantic`: vertical/archetype/voice/keywords/confidence (LLM from safe structured signals only)
- `meta`: finalUrl, elapsedMs, fetchMode, errors

---

## 2) Non-Negotiables

1. Deterministic extraction first (server-side, no client extraction).
2. LLM only for semantic enrichment from structured-safe signals (no raw HTML).
3. Explicit graceful degradation:
   - Never silently return empty fields.
   - Always append failure reasons to `meta.errors[]`.
4. Fallback mode required:
   - If Playwright fails/blocked, use HTTP+Cheerio collector.
   - Set `meta.fetchMode = "http_fallback"`.

---

## 3) Output Contract

```json
{
  "identity": { "brandName": "", "tagline": "", "domain": "" },
  "platform": { "engine": "custom", "confidence": 0, "hints": [] },
  "logos": [{ "url": "", "kind": "header", "score": 0, "sourceUrl": "" }],
  "primaryLogoUrl": "",
  "fonts": { "families": [], "primary": "", "secondary": "", "weights": [] },
  "palette": {
    "hex": [],
    "primary": "",
    "secondary": "",
    "accent": "",
    "neutrals": [],
    "sources": []
  },
  "uiSignals": {
    "buttonStyle": "",
    "borderRadiusHint": "",
    "spacingHint": "",
    "shadowHint": "",
    "densityScore": 0
  },
  "textSamples": {
    "title": "",
    "description": "",
    "h1": "",
    "heroText": "",
    "navTextSample": ""
  },
  "semantic": {
    "vertical": "unknown",
    "archetype": "unspecified",
    "brandVoice": "neutral",
    "keywords": [],
    "confidence": 0
  },
  "meta": {
    "finalUrl": "",
    "elapsedMs": 0,
    "fetchMode": "playwright",
    "errors": []
  }
}
```

---

## 4) Required Pipeline Order

1. Collect (`playwright`)
2. If collect fails: collect (`http_fallback`)
3. Deterministic extraction:
   - `identity`
   - `platform`
   - `logos`
   - `fonts`
   - `palette`
   - `uiSignals`
   - `textSamples`
4. Semantic enrichment (Gemini text model only, safe envelope)
5. Compose profile JSON with `meta.errors[]`
6. Persist profile and raw signals

---

## 5) Collector Requirements (Playwright)

Navigation strategy:
- `goto(..., waitUntil: "domcontentloaded")`
- best-effort `waitForLoadState("networkidle", timeout: 8000)`
- stable gate: wait for `header` and (`main section` OR product-card-like selector)

Collect in `page.evaluate`:
- `title`, `description`, `h1`, `heroText`, `navTextSample`, `topTextSample`
- `siteName` (`og:site_name`), `generator`, `ogImage`, icon links
- `assetHosts` from `script/src`, `link/href`, `img/src`
- `platformHints` and `domSignatures`:
  - Shopify: `/cdn/shop/`, `shopify-features`, `window.Shopify`, generator
  - Tiendanube: `nuvemshop`, `tiendanube`, `assets.nuvemshop.com`, generator
  - Pretienda: `pretienda` markers
- `cssVars` from `:root`
- `styleSamples` for key selectors:
  - `header`, `body`, `main`, `h1`, `nav a`, `button`, `[role="button"]`, `footer`, product title/price
- `stylesheetColorHints` from CSS rules (bounded scan)
- `fontFaceHints` from `@font-face`
- `fontLinks` from stylesheets / Google Fonts
- `logoCandidates`:
  - header `img` with alt/class/id/dimensions/bbox
  - inline header SVG signature (no full SVG body)
  - `og:image`, favicons

---

## 6) HTTP Fallback Collector Requirements

If Playwright fails:
- Fetch HTML with timeout and redirects enabled
- Parse with Cheerio
- Extract partial signals:
  - title, description, og/site meta, og:image, icons, generator, asset hosts, platform hints
- Return same collected shape with sparse defaults
- Add explicit fallback reason to errors

Expected behavior:
- `meta.fetchMode = "http_fallback"`
- still return partial `identity/platform/logos` where possible

---

## 7) Deterministic Extractor Rules

### Platform
Weighted evidence from:
- generator
- asset hosts
- platform hints
- DOM signatures
- URL host/path

Return:
- `engine` from `shopify | tiendanube | pretienda | custom`
- `confidence` clamped 0..1
- `hints[]`

### Logos
Rank candidates by:
- kind (`header` > `svg` > `ogimage` > `favicon`)
- logo tokens in URL/alt/source
- brand-name match in URL/alt
- dimensions and aspect ratio sanity

Try fetch+validate image content.
If upload exists in target project, upload and use CDN URL; otherwise keep source URL and add error note.

### Fonts
Merge and dedupe from:
- computed style samples (`fontFamily`)
- Google Fonts URL params
- `@font-face` hints
- collect font weights from samples

### Palette
Merge/rank colors from:
- css vars
- style samples (text/bg/border)
- stylesheet color tokens
- optional logo palette hints

Return:
- `hex[]`, `primary`, `secondary`, `accent`, `neutrals[]`, `sources[]`

### UI Signals
From style samples:
- border radius profile
- spacing profile
- shadow presence
- density score

### Identity
Brand name from:
- `siteName` -> title first segment -> domain

Tagline from:
- description -> h1/hero/top sample

---

## 8) Semantic Enrichment Rules (Gemini)

Model:
- `GEMINI_TEXT_MODEL` (text reasoning only)
- keep image model env var untouched for other features

Allowed input envelope:
- identity
- platform
- text samples
- palette summary
- font families
- UI hints
- has/no-logo flag

Prompt requires strict JSON:
- `{ vertical, archetype, brandVoice, keywords, confidence }`

Constraints:
- confidence clamped 0..1
- if no logo/image evidence, cap confidence to `<= 0.65`

---

## 9) Environment Variables

Required:
- `GEMINI_API_KEY`
- `GEMINI_TEXT_MODEL` (recommended `gemini-1.5-pro` or `gemini-2.0-flash`)

Keep unchanged:
- `POSTTY_GEMINI_MODEL` (image generation model, not for text extraction)

Optional for logo upload:
- storage/bucket credentials in target project

---

## 10) Smoke Tests (Must Pass)

Create executable smoke script that runs extraction against:

- Shopify: `https://starconcept.co`
- Tiendanube: `https://yadashop.mitiendanube.com`
- Pretienda: env override + fallback optional if no reachable public URL

Assertions for non-fallback runs:
- `platform.confidence > 0.6`
- `logos.length >= 1`
- `fonts.families.length >= 2`
- `palette.hex.length >= 5`

Assertions for fallback runs:
- `fetchMode === "http_fallback"`
- `meta.errors.length > 0`
- partial identity/platform still returned

---

## 11) Reference File Structure (Example)

```text
src/modules/brandIntelligence/
  types.ts
  brandJobProcessor.ts
  collectors/
    websiteCollector.ts
    httpFallbackCollector.ts
  extractors/
    identityExtractor.ts
    platformExtractor.ts
    logoExtractor.ts
    fontExtractor.ts
    paletteExtractor.ts
    uiSignalsExtractor.ts
    semanticEnricher.ts
```

---

## 12) Cursor Handoff Prompt (Use in Other Project)

Use this prompt in the new project together with this file:

```text
Implement the Brand DNA Website Scraper exactly as specified in BRAND_DNA_IMPLEMENTATION_GUIDE.md.
Follow pipeline order, output contract, and non-negotiables strictly.
Do deterministic extraction server-side first, semantic via GEMINI_TEXT_MODEL only from safe structured signals.
Add HTTP fallback with explicit meta.errors and fetchMode.
Add smoke tests for Shopify/Tiendanube/Pretienda with fallback-aware assertions.
Do not change unrelated modules.
```

---

## 13) Common Failure Modes

- Missing fonts/palette/logos in output:
  - collector too shallow or not passing style/font/color hints downstream
- Empty semantic:
  - model key missing or prompt not strict JSON
- Wrong platform:
  - insufficient weighted hints or missing host/dom checks
- Silent degradation:
  - extractor exceptions not appended to `meta.errors[]`

---

## 14) Done Criteria

Implementation is complete when:

1. Output JSON matches section 3 contract.
2. Deterministic + fallback behavior matches sections 4-7.
3. Semantic rules match section 8.
4. Smoke tests pass per section 10.

