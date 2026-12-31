// Build the complete brand set, including platform icons, from the same paths as the UI.
import sharp from "sharp";
import { loadSync } from "opentype.js";
import { fileURLToPath } from "node:url";
import { buildAppIcons, lake, logo, write } from "./build-app-icons.mjs";

const font = loadSync(
  fileURLToPath(new URL("./fonts/PlusJakartaSans-SemiBold.ttf", import.meta.url)),
);

function lockup(label, color) {
  const text = font.getPath(label, 160, 103, 94);
  const width = Math.ceil(text.getBoundingBox().x2) + 4;
  return `<svg width="${width}" height="144" viewBox="0 0 ${width} 144" xmlns="http://www.w3.org/2000/svg">
  <g transform="scale(0.206)">${logo(color)}</g>
  <path d="${text.toPathData(2)}" fill="${color}"/>
</svg>\n`;
}

// Retain the public asset paths used by existing docs and external embeds.
for (const [variant, color] of Object.entries({
  white: "#FFFFFF",
  black: "#000000",
  green: "#007866",
})) {
  const mark = `<svg width="700" height="700" viewBox="0 0 700 700" xmlns="http://www.w3.org/2000/svg">${logo(color)}</svg>\n`;
  for (const slug of ["paseo", "paseo-hub"])
    write(`assets/brand/marks/${slug}-${variant}.svg`, mark);
  if (variant === "green") continue;
  for (const [slug, label] of [
    ["paseo", "QianDaoLake"],
    ["paseo-hub", "QianDaoLake Hub"],
    ["hub", "Hub"],
  ]) {
    write(`assets/brand/lockups/${slug}-${variant}.svg`, lockup(label, color));
  }
}

// NSIS uses 24-bit, bottom-up BGR rows, padded to a multiple of four bytes.
async function installerBitmap(width, height, content) {
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="${lake.background}"/>${content}</svg>`;
  const pixels = await sharp(Buffer.from(svg), { density: 288 })
    .resize(width, height)
    .removeAlpha()
    .flip()
    .raw()
    .toBuffer();
  const stride = Math.ceil((width * 3) / 4) * 4;
  const bmp = Buffer.alloc(54 + stride * height);
  bmp.write("BM");
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeUInt32LE(width, 18);
  bmp.writeUInt32LE(height, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  bmp.writeUInt32LE(stride * height, 34);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const source = (y * width + x) * 3;
      const dest = 54 + y * stride + x * 3;
      bmp[dest] = pixels[source + 2];
      bmp[dest + 1] = pixels[source + 1];
      bmp[dest + 2] = pixels[source];
    }
  }
  return bmp;
}

const caption = (x, y, size) =>
  `<path fill="#F0FFFA" d="${font.getPath("QianDaoLake", x, y, size).toPathData(2)}"/>`;
write(
  "packages/desktop/assets/installerHeader.bmp",
  await installerBitmap(
    150,
    57,
    `<g transform="translate(7 7.5) scale(.06)">${logo()}</g>${caption(54, 33, 13.5)}`,
  ),
);
write(
  "packages/desktop/assets/installerSidebar.bmp",
  await installerBitmap(
    164,
    314,
    `<g transform="translate(33 51) scale(.14)">${logo()}</g>${caption(25, 174, 17)}
  <path fill="#0C5062" d="M0 250C83 250 90 203 164 210V314H0Z"/>
  <path fill="#137889" d="M0 245C68 228 99 281 164 259V314H0Z"/>
  <path fill="#0D445B" d="M0 287C93 310 108 254 164 273V314H0Z"/>`,
  ),
);
await buildAppIcons();
