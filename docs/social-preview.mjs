// Renders docs/social-preview.svg to docs/social-preview.png at exactly 1280x640,
// the size GitHub wants for Settings -> Social preview.
//
//   node docs/social-preview.mjs
//
// Uses sharp, which is already present at the repo root. Edit the SVG, re-run this.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const svg = readFileSync(join(here, 'social-preview.svg'));

const png = await sharp(svg, { density: 144 })
  .resize(1280, 640, { fit: 'fill' })
  .png({ compressionLevel: 9 })
  .toBuffer();

writeFileSync(join(here, 'social-preview.png'), png);
const { width, height } = await sharp(png).metadata();
console.log(`docs/social-preview.png  ${width}x${height}  ${png.length} bytes`);
