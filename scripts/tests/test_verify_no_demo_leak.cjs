const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { scanDemoLeaks } = require("../verify-no-demo-leak.cjs");

function makeFixture() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "scrobbl-demo-leak-"));
}

test("clean production output passes", () => {
  const dir = makeFixture();
  fs.writeFileSync(path.join(dir, "app.js"), 'const x = "/favicon.svg";');
  fs.writeFileSync(path.join(dir, "index.html"), "<html></html>");
  assert.deepEqual(scanDemoLeaks(dir), []);
});

test("a leaked demo flag identifier fails the check", () => {
  const dir = makeFixture();
  fs.writeFileSync(path.join(dir, "app.js"), "if (__DEMO_MODE__) boot();");
  const violations = scanDemoLeaks(dir);
  assert.equal(violations.length, 1);
  assert.match(violations[0], /__DEMO_MODE__/);
});

test("demo-only topbar slot identifiers must be tree-shaken", () => {
  const dir = makeFixture();
  fs.writeFileSync(
    path.join(dir, "app.js"),
    "setTopbarDemoControl(null); TopbarDemoSlot();",
  );
  const violations = scanDemoLeaks(dir);
  assert.equal(violations.length, 2);
});

test("demo-only asset paths fail the check", () => {
  const dir = makeFixture();
  fs.mkdirSync(path.join(dir, "demo"));
  fs.writeFileSync(path.join(dir, "demo", "engine.js"), "");
  const violations = scanDemoLeaks(dir);
  assert.equal(violations.length, 1);
  assert.match(violations[0], /demo/);
});

test("CLI exits non-zero for a leaking directory and zero for a clean one", () => {
  const script = path.join(__dirname, "..", "verify-no-demo-leak.cjs");
  const clean = makeFixture();
  fs.writeFileSync(path.join(clean, "app.js"), "ok");
  const ok = spawnSync(process.execPath, [script, clean], {
    encoding: "utf8",
  });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  const leaky = makeFixture();
  fs.writeFileSync(path.join(leaky, "app.js"), "__DEMO_MODE__");
  const bad = spawnSync(process.execPath, [script, leaky], {
    encoding: "utf8",
  });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /__DEMO_MODE__/);
});
