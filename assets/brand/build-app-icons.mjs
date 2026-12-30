// Regenerate icons without needing a platform SDK. Run build.mjs for the full brand set.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const brandDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(brandDir, "../..");
export const lake = JSON.parse(readFileSync(path.join(brandDir, "lake.json"), "utf8"));
const TILE = 700;
const TILE_RADIUS = 185;

export function write(file, data) {
  const target = path.join(repoRoot, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, data);
}

export function logo(color) {
  const defs = lake.layers
    .map(
      ({ name, colors }) =>
        `<linearGradient id="${name}" x1="0" y1="0" x2="0.28" y2="1"><stop stop-color="${colors[0]}"/><stop offset="1" stop-color="${colors[1]}"/></linearGradient>`,
    )
    .join("\n");
  const paths = lake.layers
    .map(({ name, path: d }) => `<path d="${d}" fill="${color ?? `url(#${name})`}"/>`)
    .join("\n");
  return color ? paths : `<defs>${defs}</defs>\n${paths}`;
}

// Apple's continuous corner. Each pair is a distance back along the incoming edge and a distance
// along the outgoing edge, in units of the corner radius.
const CORNER_SEGMENTS = [
  ["C", [1.08849296, 0], [0.86840694, 0], [0.66993427, 0.065496]],
  ["L", [0.63149399, 0.074911]],
  ["C", [0.37282392, 0.16905899], [0.16905899, 0.37282392], [0.074911, 0.63149399]],
  ["L", [0.065496, 0.66993427]],
  ["C", [0, 0.86840694], [0, 1.08849296], [0, 1.52866483]],
];
const CORNER_START = [1.52866483, 0];

function continuousSquarePath(inset) {
  const near = inset;
  const far = TILE - inset;
  const radius = TILE_RADIUS - inset;
  const corners = [
    { at: [far, near], incoming: [1, 0], outgoing: [0, 1] },
    { at: [far, far], incoming: [0, 1], outgoing: [-1, 0] },
    { at: [near, far], incoming: [-1, 0], outgoing: [0, -1] },
    { at: [near, near], incoming: [0, -1], outgoing: [1, 0] },
  ];
  const commands = corners.map(({ at, incoming, outgoing }, cornerIndex) => {
    const point = ([back, along]) =>
      [0, 1]
        .map((axis) => at[axis] - incoming[axis] * back * radius + outgoing[axis] * along * radius)
        .map((value) => Number(value.toFixed(2)))
        .join(" ");
    const segments = CORNER_SEGMENTS.map(
      ([command, ...points]) => `${command}${points.map(point).join(" ")}`,
    );
    return `${cornerIndex === 0 ? "M" : "L"}${point(CORNER_START)}${segments.join("")}`;
  });
  return `${commands.join("")}Z`;
}

function centered(scale, content) {
  return `<g transform="translate(350 350) scale(${scale}) translate(-350 -350)">${content}</g>`;
}

function svg(content, size = 1024) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 700 700" xmlns="http://www.w3.org/2000/svg">\n${content}\n</svg>\n`;
}

function tile({ square = false, scale = 0.9, dev = false, badge } = {}) {
  const shape = square ? '<rect width="700" height="700"' : `<path d="${continuousSquarePath(0)}"`;
  const background = `${shape} fill="${dev ? "#1967CF" : lake.background}"/>`;
  const grid = dev
    ? `<path d="${continuousSquarePath(24)}" fill="none" stroke="white" stroke-opacity=".65" stroke-width="4" stroke-dasharray="14 10"/>`
    : "";
  const mark = centered(scale, logo(dev ? "#FFFFFF" : undefined));
  const dot = badge
    ? `<circle cx="570" cy="570" r="111" stroke="${lake.background}" stroke-width="32" fill="${badge}"/>`
    : "";
  return background + grid + mark + dot;
}

function rasterizer(markup) {
  const source = Buffer.from(markup);
  const sized = (size) => sharp(source).resize(size, size);
  return {
    png: (size) => sized(size).png({ compressionLevel: 9 }).toBuffer(),
    opaquePng: (size) => sized(size).removeAlpha().png({ compressionLevel: 9 }).toBuffer(),
    rgba: (size) => sized(size).ensureAlpha().raw().toBuffer(),
  };
}

// ICO: a directory of PNG-encoded entries. A size byte of 0 means 256.
function encodeIco(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);

  let offset = header.length + entries.length * 16;
  const directory = entries.map(({ size, png }) => {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size % 256, 0);
    entry.writeUInt8(size % 256, 1);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });

  return Buffer.concat([header, ...directory, ...entries.map((entry) => entry.png)]);
}

function icnsElement(type, data) {
  const header = Buffer.alloc(8);
  header.write(type, 0, "latin1");
  header.writeUInt32BE(header.length + data.length, 4);
  return Buffer.concat([header, data]);
}

// The 16 and 32 pixel ICNS slots predate PNG: three run-length-encoded colour planes plus a
// separate 8-bit alpha mask. A control byte below 128 copies the next (byte + 1) values, so
// literal-only chunks are a valid encoding.
function icnsLegacyElements(colorType, maskType, rgba) {
  const pixels = rgba.length / 4;
  const chunks = [];
  for (let channel = 0; channel < 3; channel += 1) {
    for (let start = 0; start < pixels; start += 128) {
      const length = Math.min(128, pixels - start);
      const chunk = Buffer.alloc(length + 1);
      chunk[0] = length - 1;
      for (let index = 0; index < length; index += 1) {
        chunk[index + 1] = rgba[(start + index) * 4 + channel];
      }
      chunks.push(chunk);
    }
  }
  const mask = Buffer.alloc(pixels);
  for (let index = 0; index < pixels; index += 1) {
    mask[index] = rgba[index * 4 + 3];
  }
  return [icnsElement(colorType, Buffer.concat(chunks)), icnsElement(maskType, mask)];
}

async function encodeIcns(icon) {
  const pngSlots = [
    ["ic07", 128],
    ["ic08", 256],
    ["ic09", 512],
    ["ic10", 1024],
    ["ic11", 32],
    ["ic12", 64],
    ["ic13", 256],
    ["ic14", 512],
  ];
  const elements = [
    ...icnsLegacyElements("is32", "s8mk", await icon.rgba(16)),
    ...icnsLegacyElements("il32", "l8mk", await icon.rgba(32)),
  ];
  for (const [type, size] of pngSlots) {
    elements.push(icnsElement(type, await icon.png(size)));
  }
  const body = Buffer.concat(elements);
  const header = Buffer.alloc(8);
  header.write("icns", 0, "latin1");
  header.writeUInt32BE(header.length + body.length, 4);
  return Buffer.concat([header, body]);
}

async function ico(icon, sizes) {
  return encodeIco(
    await Promise.all(sizes.map(async (size) => ({ size, png: await icon.png(size) }))),
  );
}

function composer(dir, squares) {
  const rgb = lake.background
    .slice(1)
    .match(/../g)
    .map((hex) => (parseInt(hex, 16) / 255).toFixed(5))
    .join(",");
  const config = {
    fill: { solid: `srgb:${rgb},1.00000` },
    groups: [
      {
        layers: [{ "image-name": "lake.svg", name: "lake" }],
        shadow: { kind: "neutral", opacity: 0.5 },
        translucency: { enabled: false, value: 0.5 },
      },
    ],
    "supported-platforms": { squares },
  };
  write(`${dir}/icon.json`, JSON.stringify(config, null, 2) + "\n");
  write(`${dir}/Assets/lake.svg`, svg(centered(0.9, logo())));
}

async function desktop() {
  const dir = "packages/desktop/assets";
  // macOS masks its Icon Composer input, but draws ICNS and dev Dock images as supplied.
  const mac = rasterizer(svg(centered(824 / 1024, tile())));
  const dev = rasterizer(svg(centered(824 / 1024, tile({ dev: true }))));
  const icon = rasterizer(svg(centered(928 / 1024, tile())));
  for (const [file, size] of [
    ["icon", 512],
    ["32x32", 32],
    ["64x64", 64],
    ["128x128", 128],
    ["128x128@2x", 256],
  ]) {
    write(`${dir}/${file}.png`, await icon.png(size));
  }
  write(`${dir}/icon.ico`, await ico(icon, [32, 16, 24, 48, 64, 256]));
  write(`${dir}/icon.icns`, await encodeIcns(mac));
  write(`${dir}/icon-dev.png`, await dev.png(1024));
  composer(`${dir}/icon.icon`, ["macOS"]);
}

const app = "packages/app/assets/images";
const web = "packages/website/public";
const pwa = "packages/app/public";

async function mobile() {
  const square = rasterizer(svg(tile({ square: true })));
  const rounded = rasterizer(svg(tile()));
  const main = await square.opaquePng(1024);
  write(`${app}/icon.png`, main);
  write("packages/harmony/assets/app_icon.png", main);
  write("fastlane/metadata/android/en-US/images/icon.png", await square.opaquePng(512));
  write(`${pwa}/apple-touch-icon.png`, await square.opaquePng(180));
  write(`${web}/apple-touch-icon.png`, await square.opaquePng(180));
  write(`${app}/splash-icon.png`, await rounded.png(1024));
  composer(`${app}/QianDaoLake.icon`, "shared");

  // Furthest tip is the Q's tail. Keep it inside the Android 66/108 and PWA 80% safe circles.
  for (const [kind, color] of [
    ["foreground", undefined],
    ["monochrome", "#FFFFFF"],
  ]) {
    write(
      `${app}/android-icon-${kind}.png`,
      await rasterizer(svg(centered(0.54, logo(color)))).png(1024),
    );
  }
  write(
    `${app}/notification-icon.png`,
    await rasterizer(svg(centered(0.94, logo("#FFFFFF")))).png(96),
  );
  const maskable = rasterizer(svg(tile({ square: true, scale: 0.7 })));
  for (const size of [192, 512]) {
    write(`${pwa}/pwa-icon-${size}.png`, await rounded.png(size));
    write(`${pwa}/pwa-icon-maskable-${size}.png`, await maskable.opaquePng(size));
  }
}

async function browser() {
  const icon = svg(tile());
  for (const file of [
    "assets/brand/qiandaolake.svg",
    `${web}/logo.svg`,
    `${web}/favicon.svg`,
    "docs/webview/assets/lake.svg",
    "packages/server/src/server/admin/ui/lake.svg",
  ])
    write(file, icon);
  const favicon = rasterizer(icon);
  write(`${web}/favicon.ico`, await ico(favicon, [48, 32, 16]));
  write(`${app}/favicon.png`, await favicon.png(48));
  write("docs/webview/assets/favicon.png", await favicon.png(48));
  for (const mode of ["light", "dark"]) {
    for (const [suffix, badge] of [
      ["", undefined],
      ["-running", "#3B82F6"],
      ["-attention", "#22C55E"],
    ]) {
      const file = `${app}/favicon-${mode}${suffix}`;
      const source = svg(tile({ badge }));
      write(`${file}.svg`, source);
      write(`${file}.png`, await rasterizer(source).png(48));
    }
  }
}

export async function buildAppIcons() {
  await desktop();
  await mobile();
  await browser();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await buildAppIcons();
