import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const read = (path, encoding = "utf8") => readFile(new URL(path, root), encoding);

const [template, sourceStyles, app, worker, glue, wasm] = await Promise.all([
  read("src/index.html"),
  read("src/styles.css"),
  read("src/app.js"),
  read("src/worker.js"),
  read("engine/audio-engine.js"),
  read("engine/audio-engine.wasm", "base64"),
]);

const normalize = (value) => value.replace(/\r\n?/g, "\n");
const hash = (value) => createHash("sha256").update(normalize(value)).digest("base64");
const fontUrl = /url\("(fonts\/[a-z-]+\.woff2)"\)/g;
const fonts = new Map(await Promise.all(
  [...sourceStyles.matchAll(fontUrl)].map(async ([, path]) => [path, await read(`src/${path}`, "base64")]),
));
const styles = normalize(sourceStyles.replace(fontUrl, (_, path) => `url("data:font/woff2;base64,${fonts.get(path)}")`));
const workerSource = `${normalize(worker)}\n${normalize(glue)}`;
if (/<\/script[\s/>]/i.test(app) || /<\/script[\s/>]/i.test(workerSource)) {
  throw new Error("Script text contains an HTML closing tag.");
}

const csp = [
  "default-src 'none'",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "font-src data:",
  "worker-src blob:",
  `script-src 'sha256-${hash(app)}' 'wasm-unsafe-eval'`,
  `style-src 'sha256-${hash(styles)}'`,
].join("; ");

const replacements = { csp, styles, app: normalize(app), worker: workerSource, wasm };
const html = template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
  if (!Object.hasOwn(replacements, key)) throw new Error(`Unknown placeholder: ${key}`);
  return replacements[key];
});

await writeFile(new URL("index.html", root), html);
