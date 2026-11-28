'use strict';

// Renders build/icon-source.webp to build/icon.png using an offscreen Electron
// window, so no image tooling is needed.
//
// Usage: electron scripts/make-icon.js [--size 512] [--out build/icon.png] [--source <image>]

const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..');

function arg(name, fallback) {
  const index = process.argv.indexOf('--' + name);
  if (index !== -1 && process.argv[index + 1]) return process.argv[index + 1];
  return fallback;
}

const SIZE = Number(arg('size', '512'));
const sourcePath = path.resolve(arg('source', path.join(root, 'build', 'icon-source.webp')));
const outputPath = path.resolve(arg('out', path.join(root, 'build', 'icon.png')));

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  if (!fs.existsSync(sourcePath)) throw new Error('Icon source not found: ' + sourcePath);

  const page = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;background:transparent;overflow:hidden;}
    img{display:block;width:${SIZE}px;height:${SIZE}px;object-fit:cover;}
  </style></head><body><img src="${pathToFileURL(sourcePath).href}" /></body></html>`;

  const tempFile = path.join(os.tmpdir(), 'cozy-icon-' + process.pid + '.html');
  fs.writeFileSync(tempFile, page, 'utf8');

  const win = new BrowserWindow({
    width: SIZE,
    height: SIZE,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    webPreferences: { offscreen: true }
  });

  win.webContents.setFrameRate(30);
  await win.loadFile(tempFile);
  await new Promise((resolve) => setTimeout(resolve, 1200));

  const image = await win.webContents.capturePage();
  if (image.isEmpty()) throw new Error('capturePage returned an empty image');

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, image.resize({ width: SIZE, height: SIZE, quality: 'best' }).toPNG());
  console.log('Wrote', outputPath, image.getSize());
  fs.unlinkSync(tempFile);
  app.exit(0);
}).catch((error) => {
  console.error(error);
  app.exit(1);
});
