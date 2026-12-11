/* Validates that every Mermaid block in every markdown file under docs/ parses. */
import fs from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";

const dom = new JSDOM("<!DOCTYPE html><html><body></body></html>");
globalThis.window = dom.window;
globalThis.document = dom.window.document;
Object.defineProperty(globalThis, "navigator", {
  value: dom.window.navigator,
  configurable: true,
});
globalThis.SVGElement = dom.window.SVGElement;

const mermaid = (await import("mermaid")).default;
mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });

const docsDir = new URL("../docs/", import.meta.url).pathname;
function collectMarkdownFiles(dir) {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return collectMarkdownFiles(full);
      return entry.name.endsWith(".md") ? [full] : [];
    });
}
const files = collectMarkdownFiles(docsDir);
let blocks = 0;
let failed = false;
for (const file of files) {
  const doc = fs.readFileSync(file, "utf8");
  const re = /```mermaid\n([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(doc)) !== null) {
    blocks += 1;
    try {
      const res = await mermaid.parse(m[1]);
      console.log(`MERMAID PARSE OK: ${file} block ${blocks}`, JSON.stringify(res));
    } catch (e) {
      failed = true;
      console.error(`MERMAID PARSE FAIL: ${file} block ${blocks}:`, String(e.message ?? e).slice(0, 800));
    }
  }
}
if (blocks === 0) {
  console.error("NO MERMAID BLOCKS FOUND IN docs/");
  process.exit(1);
}
process.exit(failed ? 1 : 0);
