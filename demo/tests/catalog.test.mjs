// SPDX-License-Identifier: GPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 itsmrma and scrobbl.rs contributors
/**
 * Catalog contract tests (ticket #337): the declarative 42-artist roster that
 * feeds the deterministic synthetic archive.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { CATALOG } from "../src/catalog.ts";

const CORE_ROSTER = [
  "BTS",
  "Ado",
  "Linkin Park",
  "Bring Me The Horizon",
  "BLACKPINK",
  "LISA",
  "ROSÉ",
  "EXO",
  "LiSA",
  "Aimer",
  "Hatsune Miku",
  "Nightcord at 25:00",
];

test("catalog holds 42 artists inside the 35-50 contract window", () => {
  assert.equal(CATALOG.artists.length, 42);
  assert.ok(CATALOG.artists.length >= 35 && CATALOG.artists.length <= 50);
});

test("catalog stays near the ~110 album / curated-track compact target", () => {
  // ~110 albums per spec #334. Tracks are a curated subset of the real
  // releases (verified data only), not full album track listings.
  assert.ok(CATALOG.albums.length >= 100 && CATALOG.albums.length <= 125);
  assert.ok(CATALOG.tracks.length >= 180 && CATALOG.tracks.length <= 260);
});

test("the required core roster is present", () => {
  const names = new Set(CATALOG.artists.map((artist) => artist.name));
  for (const name of CORE_ROSTER) {
    assert.ok(names.has(name), `missing core artist: ${name}`);
  }
});

test("BTS leads the listening weights and Ado is second", () => {
  const byWeight = [...CATALOG.artists].sort((a, b) => b.weight - a.weight);
  assert.equal(byWeight[0].name, "BTS");
  assert.equal(byWeight[1].name, "Ado");
});

test("namesakes LiSA and LISA are separate artists", () => {
  const lisa = CATALOG.artists.filter((artist) => artist.name === "LiSA");
  const allCaps = CATALOG.artists.filter((artist) => artist.name === "LISA");
  assert.equal(lisa.length, 1);
  assert.equal(allCaps.length, 1);
  assert.notEqual(lisa[0].id, allCaps[0].id);
  // Every track of one namesake belongs exclusively to that artist.
  for (const track of CATALOG.tracks) {
    if (track.artistId === lisa[0].id) {
      assert.equal(CATALOG.artistById.get(track.artistId).name, "LiSA");
    }
  }
});

test("every synthetic artist, album, and track carries spotifyUrl null", () => {
  for (const artist of CATALOG.artists) {
    assert.equal(artist.spotifyUrl, null);
  }
  for (const album of CATALOG.albums) {
    assert.equal(album.spotifyUrl, null);
  }
  for (const track of CATALOG.tracks) {
    assert.equal(track.spotifyUrl, null);
  }
});

test("ids are unique across artists, albums, and tracks", () => {
  const seen = new Set();
  for (const entity of [
    ...CATALOG.artists,
    ...CATALOG.albums,
    ...CATALOG.tracks,
  ]) {
    assert.ok(!seen.has(entity.id), `duplicate id: ${entity.id}`);
    seen.add(entity.id);
  }
});

test("multi-edition groups pair a single with the album edition", () => {
  // BTS "Dionysus" exists as a 2020 single and on MAP OF THE SOUL : 7.
  const dionysus = CATALOG.tracks.filter((t) => t.name === "Dionysus");
  assert.equal(dionysus.length, 2);
  const dionysusAlbums = new Set(
    dionysus.map((t) => CATALOG.albumById.get(t.albumId).name),
  );
  assert.ok(dionysusAlbums.has("Dionysus"));
  assert.ok(dionysusAlbums.has("MAP OF THE SOUL : 7"));
  // RADWIMPS "Zenzenzense" exists as a single and on the Your.Name. OST.
  const zenzenzense = CATALOG.tracks.filter((t) => t.name === "Zenzenzense");
  assert.equal(zenzenzense.length, 2);
  const zenAlbums = new Set(
    zenzenzense.map((t) => CATALOG.albumById.get(t.albumId).name),
  );
  assert.ok(zenAlbums.has("Zenzenzense"));
  assert.ok(zenAlbums.has("Your.Name."));
});

test("every artist has albums, every album has tracks, with real durations", () => {
  for (const artist of CATALOG.artists) {
    const albums = CATALOG.albumsByArtist.get(artist.id);
    assert.ok(albums && albums.length >= 1, `${artist.name} has no albums`);
    for (const album of albums) {
      assert.ok(
        (CATALOG.tracksByAlbum.get(album.id) ?? []).length >= 1,
        `${album.name} has no tracks`,
      );
    }
  }
  for (const track of CATALOG.tracks) {
    // Realistic published durations: between 30 s and 10 minutes.
    assert.ok(track.durationMs >= 30_000 && track.durationMs <= 600_000);
  }
});

test("album years are plausible release eras", () => {
  for (const album of CATALOG.albums) {
    assert.ok(album.year >= 1970 && album.year <= 2026, album.name);
  }
});
