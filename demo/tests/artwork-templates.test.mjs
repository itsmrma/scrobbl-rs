// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
//
// SVG placeholder template invariants for the demo artwork seam (ticket
// #338). Runs on the Node test runner with type stripping, like
// scripts/tests/test_hash_routing.mjs: it exercises only the public demo
// modules, never internal helpers.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ARTWORK_ACCENTS,
  ARTWORK_BACKDROP,
  ARTWORK_SIZE,
  ARTWORK_TEMPLATES,
  accentIndexFor,
  defaultTemplateIndex,
  entityArtworkDataUrl,
  entityArtworkSvg,
  placeholderDataUrl,
  placeholderSvg,
  proceduralCredit,
  svgDataUrl,
  templateSvg,
} from "../src/artwork.ts";

const SAMPLE_IDS = [
  "bts",
  "ado",
  "linkin-park",
  "bring-me-the-horizon",
  "blackpink",
  "lisa",
  "rose",
  "exo",
  "lisa",
  "aimer",
  "hatsune-miku",
  "nightcord-at-25-00",
  "yosi-horikawa",
  "nujabes",
  "mase",
];

test("exposes exactly three minimal templates with stable metadata", () => {
  assert.equal(ARTWORK_TEMPLATES.length, 3);
  const ids = ARTWORK_TEMPLATES.map((template) => template.id);
  assert.equal(new Set(ids).size, 3, "template ids must be unique");
  for (const template of ARTWORK_TEMPLATES) {
    assert.ok(template.title.length > 0, `${template.id} needs a title`);
    assert.ok(template.subtitle.length > 0, `${template.id} needs a subtitle`);
  }
});

test("every template declares an explicit numeric 512x512 canvas", () => {
  for (let template = 0; template < ARTWORK_TEMPLATES.length; template += 1) {
    for (const accent of ARTWORK_ACCENTS) {
      const svg = templateSvg(template, accent);
      assert.ok(
        svg.includes('width="512" height="512"'),
        `template ${template} needs explicit numeric width/height`,
      );
      assert.ok(svg.includes('viewBox="0 0 512 512"'));
      assert.ok(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'));
      assert.ok(svg.endsWith("</svg>"));
      assert.equal(ARTWORK_SIZE, 512);
    }
  }
});

test("templates are self-contained: no external references or foreignObject", () => {
  for (let template = 0; template < ARTWORK_TEMPLATES.length; template += 1) {
    const svg = templateSvg(template, ARTWORK_ACCENTS.at(0));
    // The only URL allowed in a placeholder is the SVG namespace itself.
    const httpMatches = svg.match(/https?:\/\//g) ?? [];
    assert.equal(httpMatches.length, 1, `template ${template} leaked a URL`);
    assert.ok(svg.includes('xmlns="http://www.w3.org/2000/svg"'));
    for (const forbidden of [
      "<foreignObject",
      "<image",
      "<script",
      "xlink",
      "href=",
      "url(",
      "@import",
      "<use",
    ]) {
      assert.ok(
        !svg.includes(forbidden),
        `template ${template} contains ${forbidden}`,
      );
    }
    // Pure ASCII keeps data URL encoding identical across engines.
    assert.equal(
      /^[\x00-\x7F]*$/.test(svg),
      true,
      `template ${template} must stay pure ASCII`,
    );
  }
});

test("templates use the dark slate backdrop and design-system accents", () => {
  assert.equal(ARTWORK_BACKDROP, "#1c1f27");
  assert.deepEqual(
    [...ARTWORK_ACCENTS],
    ["#c9ee8b", "#91c9f7", "#c5a3ee", "#f7b68b", "#f099ad", "#64d9c3"],
  );
  for (let template = 0; template < ARTWORK_TEMPLATES.length; template += 1) {
    for (const accent of ARTWORK_ACCENTS) {
      const svg = templateSvg(template, accent);
      assert.ok(svg.includes(`fill="${ARTWORK_BACKDROP}"`));
      assert.ok(
        svg.includes(accent),
        `template ${template} ignores the accent`,
      );
    }
  }
});

test("template pairing is deterministic and stable per kind and id", () => {
  for (const kind of ["artists", "albums"]) {
    for (const id of SAMPLE_IDS) {
      const template = defaultTemplateIndex(kind, id);
      const accent = accentIndexFor(kind, id);
      assert.equal(template, defaultTemplateIndex(kind, id));
      assert.equal(accent, accentIndexFor(kind, id));
      assert.ok(
        Number.isInteger(template) &&
          template >= 0 &&
          template < ARTWORK_TEMPLATES.length,
        `template index out of range for ${kind}/${id}`,
      );
      assert.ok(
        Number.isInteger(accent) &&
          accent >= 0 &&
          accent < ARTWORK_ACCENTS.length,
        `accent index out of range for ${kind}/${id}`,
      );
    }
  }
});

test("pairing spreads every entity across all templates and accents", () => {
  const templates = new Set();
  const accents = new Set();
  for (let i = 0; i < 300; i += 1) {
    templates.add(defaultTemplateIndex("artists", `artist-${i}`));
    accents.add(accentIndexFor("albums", `album-${i}`));
  }
  assert.equal(templates.size, ARTWORK_TEMPLATES.length);
  assert.equal(accents.size, ARTWORK_ACCENTS.length);
});

test("data URLs round-trip and stay attribute-safe", () => {
  const svg = templateSvg(0, ARTWORK_ACCENTS.at(0));
  const url = svgDataUrl(svg);
  assert.ok(url.startsWith("data:image/svg+xml,"));
  assert.equal(
    decodeURIComponent(url.slice("data:image/svg+xml,".length)),
    svg,
  );
  assert.equal(/["'\s<>]/.test(url), false, "data URL must be attribute-safe");
  assert.equal(svgDataUrl(svg), url, "encoding must be deterministic");
});

test("entity artwork data URLs are deterministic and canvas-safe", () => {
  const url = entityArtworkDataUrl("albums", "paper-lanterns", 1);
  assert.equal(url, entityArtworkDataUrl("albums", "paper-lanterns", 1));
  assert.ok(url.startsWith("data:image/svg+xml,"));
  const decoded = decodeURIComponent(url.slice("data:image/svg+xml,".length));
  assert.equal(decoded, entityArtworkSvg("albums", "paper-lanterns", 1));
  assert.ok(decoded.includes(ARTWORK_BACKDROP));
  assert.ok(decoded.includes('width="512" height="512"'));
  // Distinct entities must not all collapse onto one identical cover.
  const distinct = new Set(
    SAMPLE_IDS.map((id) => entityArtworkDataUrl("artists", id, 0)),
  );
  assert.ok(distinct.size > 1, "different ids should render different covers");
});

test("procedural credits describe the generated artwork", () => {
  const credit = proceduralCredit("albums", "paper-lanterns", 2);
  assert.ok(credit.provider.length > 0);
  assert.ok(credit.credit && /demo/i.test(credit.credit));
  assert.ok(credit.license);
  assert.equal(
    credit.image_url,
    "/api/v1/artwork/albums/paper-lanterns?template=2",
  );
  assert.equal(credit.author, null);
});

test("the shared placeholder is a valid template data URL", () => {
  assert.ok(placeholderSvg().startsWith("<svg"));
  assert.ok(placeholderDataUrl().startsWith("data:image/svg+xml,"));
  assert.equal(
    placeholderDataUrl(),
    svgDataUrl(placeholderSvg()),
    "placeholder must reuse the template encoder",
  );
});
