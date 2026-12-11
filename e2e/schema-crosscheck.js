/* Cross-check: the TS parser must accept/reject exactly the same fixtures
   that the Python/Pydantic models do (the same set asserted in
   schema/tests.py). Fixture naming convention: files prefixed valid_ or
   migrate_ must be accepted; files prefixed reject_ must be rejected. */
const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

// Self-heal: e2e/schema-out is a compiled (tsc, CommonJS) copy of
// src/lib/schema.ts + types.ts. It goes stale every time the source changes
// and nothing else regenerates it - recompile when the source is newer, so
// this check always exercises the parser the app actually ships.
(function ensureFreshCompile() {
  const src = path.join(__dirname, "..", "src", "lib", "schema.ts");
  const out = path.join(__dirname, "schema-out", "schema.js");
  const stale =
    !fs.existsSync(out) || fs.statSync(src).mtimeMs > fs.statSync(out).mtimeMs;
  if (stale) {
    execSync("npm run build:schema", {
      cwd: path.join(__dirname, ".."),
      stdio: "inherit",
    });
  }
})();

function findEmitted(dir, name) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === name) return path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = findEmitted(path.join(dir, entry.name), name);
      if (found) return found;
    }
  }
  return null;
}

const outDir = path.join(__dirname, "schema-out");
const schemaPath = findEmitted(outDir, "schema.js");
if (!schemaPath) {
  console.error(`FAIL compiled schema.js not found under ${outDir}`);
  process.exit(1);
}
const { parseWorkspace, serializeWorkspace } = require(schemaPath);

const fixturesDir = path.join(__dirname, "..", "schema", "fixtures");
const files = fs
  .readdirSync(fixturesDir)
  .filter((f) => f.endsWith(".json"))
  .sort();
let failures = 0;
for (const file of files) {
  const text = fs.readFileSync(path.join(fixturesDir, file), "utf8");
  const expectOk = file.startsWith("valid_") || file.startsWith("migrate_");
  const result = parseWorkspace(text);
  const ok = result.ok === true;
  if (expectOk === ok) {
    console.log(`PASS ${file} (${expectOk ? "accepted" : "rejected"})`);
  } else {
    failures += 1;
    const detail = ok
      ? ""
      : ` errors=${JSON.stringify(result.errors && result.errors.slice(0, 3))}`;
    console.error(
      `FAIL ${file}: expected ${expectOk ? "accept" : "reject"}, got ${
        ok ? "accept" : "reject"
      }${detail}`,
    );
  }
}
// Round-trip: for the current-version (1.1) fixture the TS
// serialize(parse(f)) must equal f byte-for-byte; for v1.0-and-older
// fixtures the parse migrates to 1.1 (labels/label_ids backfilled, version
// rewritten), so the export differs from the source but must be byte-stable
// on re-import - the same guarantee the Python suite proves as
// "migrated export stable" in schema/tests.py.
for (const file of files.filter((f) => f.startsWith("valid_") || f.startsWith("migrate_"))) {
  const raw = fs.readFileSync(path.join(fixturesDir, file), "utf8");
  const result = parseWorkspace(raw);
  if (!result.ok) {
    failures += 1;
    console.error(`FAIL ${file}: round-trip check skipped (parse failed)`);
    continue;
  }
  const once = serializeWorkspace(result.doc);
  if (raw === once) {
    console.log(`PASS ${file} (TS re-export byte-identical, ${raw.length} bytes)`);
    continue;
  }
  const again = parseWorkspace(once);
  if (again.ok && serializeWorkspace(again.doc) === once) {
    console.log(`PASS ${file} (migrated export stable, ${once.length} bytes)`);
  } else {
    failures += 1;
    const a = serializeWorkspace(again.ok ? again.doc : result.doc).split("\n");
    const b = once.split("\n");
    let at = -1;
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (a[i] !== b[i]) {
        at = i;
        break;
      }
    }
    console.error(`FAIL ${file}: migrated re-export unstable (differs at line ${at + 1})`);
  }
}
console.log(
  failures === 0
    ? `CROSS-CHECK PASSED (${files.length} fixtures)`
    : `${failures} CROSS-CHECK FAILURE(S)`,
);
process.exit(failures === 0 ? 0 : 1);
