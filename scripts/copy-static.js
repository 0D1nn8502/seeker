// Copies non-TypeScript static assets (HTML/CSS) into dist/public after tsc
// compiles the .ts files there. Written in plain Node/CommonJS (no deps) so
// it works cross-platform without relying on a shell `cp`.
const fs = require('fs');
const path = require('path');

const SRC_DIR = path.join(__dirname, '..', 'src', 'public');
const OUT_DIR = path.join(__dirname, '..', 'dist', 'public');

const STATIC_FILES = ['index.html', 'style.css'];

fs.mkdirSync(OUT_DIR, { recursive: true });

for (const file of STATIC_FILES) {
  const from = path.join(SRC_DIR, file);
  const to = path.join(OUT_DIR, file);
  fs.copyFileSync(from, to);
  console.log(`copied ${file} -> dist/public/${file}`);
}
