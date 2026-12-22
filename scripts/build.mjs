import { build } from "esbuild";
import { createHash } from "node:crypto";
import { cp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { stripTypeScriptTypes } from "node:module";

const root = new URL("../", import.meta.url);
const isolated = process.env.WORKCALC_PREVIEW === "1";
const dist = new URL(isolated ? "dist-preview/" : "dist/", root);
const { version } = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
const publicAssets = [
  "index.html", "styles.css", "manifest.webmanifest", "icons", "pdfjs", "formats/calculator-v1.schema.json", "formats/tandembox-example.json", "formats/movento-example.json", "formats/tandem-example.json", "formats/movento-linked-inputs-example.json",
  "formats/cabloxx-diagram.example.json", "formats/drill-diagram.example.json",
  "formats/cabloxx-rows.example.json", "formats/mixed-layout-rows.example.json",
  "formats/cabloxx-segmented.example.json",
  "formats/drawer-distribution.example.json", "formats/formula-limit.example.json",
  "examples/drawer-fronts.html", "examples/drilling-canvas.htm",
];

await rm(dist, { recursive: true, force: true });
for (const path of publicAssets) {
  await cp(new URL(`public/${path}`, root), new URL(path, dist), { recursive: true });
}
const index = new URL("index.html", dist);
const html = await readFile(index, "utf8");
await writeFile(index, html.replace("__APP_VERSION__", version).replace("__PREVIEW_MESSAGE__",
  isolated ? '<p role="status">Тестова версия · отделна библиотека</p>' : ""));
await writeFile(new URL("version.json", dist), JSON.stringify({ version }) + "\n");

for (const file of await readdir(new URL("src/", root))) {
  if (!file.endsWith(".ts") || ["calculator-math.ts", "html-calculator-sandbox.ts"].includes(file)) continue;
  const source = await readFile(new URL(`src/${file}`, root), "utf8");
  const input = isolated && file === "runtime-config.ts" ? source.replace('"shopdraw"', '"workcalc-preview-html-292"') : source;
  await writeFile(new URL(file.replace(/\.ts$/, ".js"), dist), stripTypeScriptTypes(input));
}

const mathBundle = await build({
  entryPoints: [fileURLToPath(new URL("src/calculator-math.ts", root))],
  outfile: fileURLToPath(new URL("calculator-math.js", dist)),
  bundle: true, minify: true, format: "esm", platform: "browser", target: "safari17",
  legalComments: "linked", metafile: true,
});
const htmlBundle = await build({
  entryPoints: [fileURLToPath(new URL("src/html-calculator-sandbox.ts", root))],
  outfile: fileURLToPath(new URL("html-calculator-sandbox.js", dist)),
  external: ["./html-calculator-format.js"], bundle: true, minify: true,
  format: "esm", platform: "browser", target: "safari17", legalComments: "linked", metafile: true,
});
const runtimeLicenses = new Set([...Object.keys(mathBundle.metafile.inputs), ...Object.keys(htmlBundle.metafile.inputs)]
  .filter(path => path.startsWith("node_modules/"))
  .map(path => path.split("/").slice(1, path.startsWith("node_modules/@") ? 3 : 2).join("/")));
for (const name of runtimeLicenses) {
  const directory = new URL(`node_modules/${name}/`, root);
  for (const license of (await readdir(directory)).filter(file => /^(licen[cs]e|notice)(\.|$)/iu.test(file))) {
    await cp(new URL(license, directory), new URL(`licenses/${name}/${license}`, dist));
  }
}

const worker = await readFile(new URL("src/sw.js", root), "utf8");
const revision = createHash("sha256").update(worker);
const assets = (await readdir(dist, { recursive: true, withFileTypes: true }))
  .filter(entry => entry.isFile())
  .map(entry => relative(fileURLToPath(dist), `${entry.parentPath}/${entry.name}`).replaceAll("\\", "/"))
  .sort();
const cacheAssets = [];
for (const asset of assets) {
  if (/\.(?:pdf|zip)$/i.test(asset)) throw new Error(`Unexpected document in release: ${asset}`);
  const body = await readFile(new URL(asset, dist));
  revision.update(asset);
  revision.update(body);
  cacheAssets.push([asset, `sha256-${createHash("sha256").update(body).digest("base64")}`]);
}

await writeFile(new URL("sw.js", dist), [
  `const REVISION = ${JSON.stringify(revision.digest("hex"))};`,
  `const ASSETS = ${JSON.stringify(cacheAssets)};`,
  worker,
].join("\n"));
