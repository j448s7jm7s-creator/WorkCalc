import { createHash } from "node:crypto";
import { cp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { stripTypeScriptTypes } from "node:module";

const root = new URL("../", import.meta.url);
const dist = new URL("dist/", root);
const { version } = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
const publicAssets = [
  "index.html", "styles.css", "manifest.webmanifest", "icons", "pdfjs", "formats/calculator-v1.schema.json",
];

await rm(dist, { recursive: true, force: true });
for (const path of publicAssets) {
  await cp(new URL(`public/${path}`, root), new URL(path, dist), { recursive: true });
}
const index = new URL("index.html", dist);
const html = await readFile(index, "utf8");
await writeFile(index, html.replace("__APP_VERSION__", version));
await writeFile(new URL("version.json", dist), JSON.stringify({ version }) + "\n");

for (const file of await readdir(new URL("src/", root))) {
  if (!file.endsWith(".ts")) continue;
  const source = await readFile(new URL(`src/${file}`, root), "utf8");
  await writeFile(new URL(file.replace(/\.ts$/, ".js"), dist), stripTypeScriptTypes(source));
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
