// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
//
// Artwork curation through the public demo API boundary (ticket #338):
// deterministic SVG placeholder resolution with zero network access, image
// picker candidates, template selection, custom uploads, unavailable artwork
// seeds, provider preference persistence, and graceful storage degradation.
//
// Runs on the Node test runner with type stripping. A mock localStorage is
// installed BEFORE the demo modules are imported (dynamic import), so the
// overlay store hydrates from persisted state exactly like a fresh page load.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ARTWORK_TEMPLATES,
  defaultTemplateIndex,
  entityArtworkDataUrl,
} from "../src/artwork.ts";

function createMockStorage(initialEntries = {}) {
  const data = new Map(Object.entries(initialEntries));
  return {
    getItem(key) {
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      data.set(key, String(value));
    },
    removeItem(key) {
      data.delete(key);
    },
    clear() {
      data.clear();
    },
    key(index) {
      return [...data.keys()][index] ?? null;
    },
    get length() {
      return data.size;
    },
    entries: data,
  };
}

function installStorage(storage) {
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
    writable: true,
  });
}

// The overlay key observed from the first committed write; every mock below
// reuses it, so "reload" simulations move the exact persisted bytes around.
const primary = createMockStorage();
installStorage(primary);
const store = await import("../src/artwork-store.ts");
const { api, artworkPreviewUrl, downloadArtwork, resolveArtworkSource } =
  await import("../src/api.ts");

function overlayKey() {
  const first = [...primary.entries][0];
  assert.ok(first, "the overlay key must have been captured by the first test");
  return first[0];
}

function reloadFromInstalledStorage() {
  const key = overlayKey();
  const raw = globalThis.localStorage.getItem(key);
  installStorage(createMockStorage(raw ? { [key]: raw } : {}));
}

test("template selection persists across a simulated reload", () => {
  store.setTemplateSelection("artists", "reload-artist", 2);
  const persisted = [...primary.entries];
  assert.equal(persisted.length, 1, "overlay must be written to storage");
  assert.ok(persisted[0][0].startsWith("scrobbl"), "demo key namespace");

  // A brand-new storage holding exactly the bytes that were written behaves
  // like a fresh browser session reading the persisted overlay.
  installStorage(createMockStorage(Object.fromEntries(persisted)));
  assert.equal(store.getTemplateSelection("artists", "reload-artist"), 2);
  assert.equal(store.hasEntityArtwork("artists", "reload-artist"), true);
});

test("corrupt stored state degrades to defaults and repairs on write", () => {
  const key = overlayKey();
  installStorage(createMockStorage({ [key]: "{not-json" }));
  assert.equal(store.getTemplateSelection("artists", "reload-artist"), null);
  assert.equal(store.hasEntityArtwork("artists", "reload-artist"), false);
  store.setTemplateSelection("artists", "repair-artist", 1);
  assert.equal(store.getTemplateSelection("artists", "repair-artist"), 1);
});

test("the picker offers the three SVG templates with procedural credits", async () => {
  const response = await api.artworkCandidates("albums", "flow-album");
  assert.equal(response.target_kind, "albums");
  assert.equal(response.target_id, "flow-album");
  assert.equal(response.candidates.length, ARTWORK_TEMPLATES.length);
  assert.equal(new Set(response.candidates.map((c) => c.id)).size, 3);
  for (let index = 0; index < response.candidates.length; index += 1) {
    const candidate = response.candidates[index];
    assert.equal(
      candidate.image_url,
      `/api/v1/artwork/albums/flow-album?template=${index}`,
    );
    assert.equal(candidate.preview_url, candidate.image_url);
    assert.ok(candidate.provider_label.length > 0);
    assert.ok(candidate.credit.provider.length > 0);
    assert.ok(candidate.credit.credit.length > 0);
    assert.equal(candidate.credit.image_url, candidate.image_url);
  }
  // The deterministic default template is presented as the current choice.
  const defaultTemplate = defaultTemplateIndex("albums", "flow-album");
  assert.equal(
    response.current_image_url,
    response.candidates[defaultTemplate].image_url,
  );
  assert.ok(Array.isArray(response.warnings));
});

test("selecting a template updates the resolved cover, credit and revision target", async () => {
  const response = await api.artworkCandidates("albums", "flow-album");
  const chosen = response.candidates[1];
  await api.artworkUrl("albums", "flow-album", chosen.image_url, chosen.credit);

  // Cover, lightbox and previews all resolve the chosen template offline.
  assert.equal(
    resolveArtworkSource("/api/v1/artwork/albums/flow-album"),
    entityArtworkDataUrl("albums", "flow-album", 1),
  );
  assert.equal(
    artworkPreviewUrl(chosen.image_url),
    entityArtworkDataUrl("albums", "flow-album", 1),
  );
  const blob = await downloadArtwork("/api/v1/artwork/albums/flow-album");
  assert.equal(blob.type, "image/svg+xml");
  const svgText = await blob.text();
  assert.ok(svgText.startsWith("<svg"));
  assert.ok(svgText.includes('width="512" height="512"'));

  // Curation state survives through the library details and credit seams.
  const details = await api.libraryDetails("albums", "flow-album");
  assert.equal(details.custom_image, true);
  assert.ok(details.image_credit);
  const credit = await api.artworkCredit("/api/v1/artwork/albums/flow-album");
  assert.equal(credit.image_url, chosen.image_url);

  // Reopening the picker marks the selected template as current.
  const reopened = await api.artworkCandidates("albums", "flow-album");
  assert.equal(reopened.current_image_url, chosen.image_url);

  // The persisted overlay survives a simulated reload.
  reloadFromInstalledStorage();
  assert.equal(
    resolveArtworkSource("/api/v1/artwork/albums/flow-album"),
    entityArtworkDataUrl("albums", "flow-album", 1),
  );
});

test("custom uploads replace the cover and carry no provider provenance", async () => {
  const payload = Buffer.from("demo upload payload").toString("base64");
  const customUrl = `data:image/png;base64,${payload}`;
  store.setCustomUpload("albums", "flow-album", customUrl);

  assert.equal(
    resolveArtworkSource("/api/v1/artwork/albums/flow-album"),
    customUrl,
  );
  const details = await api.libraryDetails("albums", "flow-album");
  assert.equal(details.custom_image, true);
  assert.equal(details.image_credit, null);
  assert.equal(
    await api.artworkCredit("/api/v1/artwork/albums/flow-album"),
    null,
  );

  const blob = await downloadArtwork("/api/v1/artwork/albums/flow-album");
  assert.equal(blob.type, "image/png");
  const bytes = new Uint8Array(await blob.arrayBuffer());
  assert.deepEqual(bytes, new Uint8Array(Buffer.from(payload, "base64")));

  // Resetting restores the deterministic default placeholder.
  await api.artworkUrl("albums", "flow-album", null);
  const defaultTemplate = defaultTemplateIndex("albums", "flow-album");
  assert.equal(
    resolveArtworkSource("/api/v1/artwork/albums/flow-album"),
    entityArtworkDataUrl("albums", "flow-album", defaultTemplate),
  );
  const cleared = await api.libraryDetails("albums", "flow-album");
  assert.equal(cleared.custom_image, false);
  assert.ok(cleared.image_credit);
});

test("the resolver never answers non-artwork paths and decodes encoded ids", () => {
  assert.equal(
    resolveArtworkSource("/api/v1/artwork/albums/flow-album/credit"),
    null,
  );
  assert.equal(
    resolveArtworkSource("/api/v1/artwork/albums/flow-album/candidates"),
    null,
  );
  assert.equal(
    resolveArtworkSource("/api/v1/artwork/albums/flow-album/upload"),
    null,
  );
  assert.equal(resolveArtworkSource("/api/v1/artwork/unavailable"), null);
  assert.equal(
    resolveArtworkSource(
      "/api/v1/artwork-preview?url=https://example.com/a.png",
    ),
    null,
  );
  assert.equal(resolveArtworkSource("https://example.com/a.png"), null);
  assert.equal(
    resolveArtworkSource("/api/v1/artwork/albums/flow%20album"),
    resolveArtworkSource("/api/v1/artwork/albums/flow album"),
  );
  // External preview URLs never touch the network: they get a local placeholder.
  assert.ok(
    artworkPreviewUrl("https://example.com/a.png").startsWith(
      "data:image/svg+xml,",
    ),
  );
});

test("upload validation mirrors the production boundary rules", async () => {
  await assert.rejects(
    () =>
      api.uploadArtwork(
        "artists",
        "reject-artist",
        new File(["x"], "notes.txt", { type: "text/plain" }),
      ),
    /PNG, JPEG or WebP/i,
  );
  await assert.rejects(
    () =>
      api.uploadArtwork(
        "artists",
        "reject-svg",
        new File(["<svg/>"], "vector.svg", { type: "image/svg+xml" }),
      ),
    /PNG, JPEG or WebP/i,
  );
  await assert.rejects(
    () =>
      api.uploadArtwork(
        "tracks",
        "reject-track",
        new File(["x"], "photo.png", { type: "image/png" }),
      ),
    /artists and albums/i,
  );
  await assert.rejects(
    () =>
      api.uploadArtwork(
        "artists",
        "reject-big",
        new File([new Uint8Array(5 * 1024 * 1024 + 1)], "huge.png", {
          type: "image/png",
        }),
      ),
    /5 MB/i,
  );
  await assert.rejects(
    () => api.artworkUrl("albums", "reject-url", "https://example.com/a.png"),
    /demo/i,
  );
  await assert.rejects(
    () => api.artworkUrl("tracks", "reject-track", null),
    /artists and albums/i,
  );
});

test("two unavailable artwork entries are seeded and resolve through curation", async () => {
  const page = await api.unavailableArtwork();
  assert.equal(page.total, 2);
  assert.deepEqual(page.counts, { artists: 1, albums: 1 });
  assert.equal(page.items.length, 2);
  for (const item of page.items) {
    assert.ok(["artists", "albums"].includes(item.kind));
    assert.ok(item.name.length > 0);
    assert.equal(typeof item.last_checked_at_ms, "number");
  }

  const artistsOnly = await api.unavailableArtwork({ kind: "artists" });
  assert.equal(artistsOnly.total, 1);
  assert.deepEqual(artistsOnly.counts, { artists: 1, albums: 1 });

  const seeded = page.items.find((item) => item.kind === "artists");
  await api.artworkUrl(
    seeded.kind,
    seeded.id,
    `/api/v1/artwork/${seeded.kind}/${encodeURIComponent(seeded.id)}?template=0`,
  );
  const afterResolve = await api.unavailableArtwork();
  assert.equal(afterResolve.total, 1);
  assert.deepEqual(afterResolve.counts, { artists: 0, albums: 1 });

  await api.artworkUrl(seeded.kind, seeded.id, null);
  assert.equal((await api.unavailableArtwork()).total, 2);
});

test("provider preferences persist across reloads", async () => {
  const settings = await api.artworkSettings();
  assert.equal(settings.providers.length, 4);
  const saved = await api.saveArtworkSettings({
    ...settings,
    providers: settings.providers.map((item, index) => ({
      ...item,
      enabled: index !== 1,
    })),
  });
  assert.equal(saved.version, settings.version + 1);
  assert.equal(saved.providers[1].enabled, false);

  // A fresh session reads the persisted preferences back.
  reloadFromInstalledStorage();
  const reopened = await api.artworkSettings();
  assert.deepEqual(reopened.providers, saved.providers);
  assert.equal(reopened.version, saved.version);
});

test("storage quota failures degrade to memory without throwing", () => {
  installStorage({
    getItem: () => null,
    setItem() {
      throw new Error("QuotaExceededError");
    },
  });
  store.setTemplateSelection("artists", "quota-artist", 1);
  assert.equal(store.getTemplateSelection("artists", "quota-artist"), 1);
  store.setCustomUpload("albums", "quota-album", "data:image/png;base64,AAAA");
  assert.equal(
    store.getCustomUpload("albums", "quota-album"),
    "data:image/png;base64,AAAA",
  );
  assert.equal(store.hasEntityArtwork("artists", "quota-artist"), true);
});
