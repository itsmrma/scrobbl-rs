import assert from "node:assert/strict";
import { test } from "node:test";
import { parseHashRoute, routeHref } from "../../frontend/src/hash-routing.ts";

test("parseHashRoute splits the route path from its query", () => {
  assert.deepEqual(parseHashRoute("#/dashboard"), {
    path: "/dashboard",
    search: "",
  });
  assert.deepEqual(parseHashRoute("#/music/artists/bts?period=year"), {
    path: "/music/artists/bts",
    search: "?period=year",
  });
  assert.deepEqual(parseHashRoute("#/history?period=week&page=2"), {
    path: "/history",
    search: "?period=week&page=2",
  });
});

test("parseHashRoute treats an empty fragment as the initial dashboard load", () => {
  assert.deepEqual(parseHashRoute(""), { path: "/", search: "" });
  assert.deepEqual(parseHashRoute("#"), { path: "/", search: "" });
  assert.deepEqual(parseHashRoute("#/"), { path: "/", search: "" });
});

test("parseHashRoute rejects fragments that are not routes", () => {
  // The "#main" skip-link target must never replace the active route.
  assert.equal(parseHashRoute("#main"), null);
});

test("routeHref builds hash-mode history and anchor URLs", () => {
  assert.equal(routeHref("/dashboard"), "#/dashboard");
  assert.equal(
    routeHref("/music/artists/bts?period=year"),
    "#/music/artists/bts?period=year",
  );
  assert.equal(routeHref("dashboard"), "#/dashboard");
});

test("hash routes round-trip through routeHref", () => {
  for (const hash of ["#/dashboard", "#/music/artists/bts?period=year", "#/"]) {
    const route = parseHashRoute(hash);
    assert.deepEqual(
      parseHashRoute(routeHref(route.path + route.search)),
      route,
    );
  }
});
