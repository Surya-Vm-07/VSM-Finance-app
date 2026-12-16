// One-off: renders the app icons into icons/ with the preinstalled Playwright Chromium.
// The PNGs are committed; run this only when the icon design changes.
const { chromium } = require('playwright');
const path = require('node:path');
// The VSM mark (same geometry as MARK in src/app/10-base.js, drawn on a 32-unit grid): two crossing
// blades on violet. The maskable icon fills the square and shrinks the blades into the safe zone.
const svg = (pad) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <rect width="32" height="32" rx="${pad ? 0 : 7}" fill="#8B5CF6"/>
  <g transform="translate(16 16) scale(${pad ? 0.7 : 1}) translate(-16 -16)">
    <path d="M7.5 8h4.6l5.2 16h-4.6z" fill="#fff" fill-opacity=".55"/>
    <path d="M19.9 8h4.6l-5.2 16h-4.6z" fill="#fff"/>
  </g></svg>`;
(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  for (const [name, size, pad] of [['icon-192.png', 192, false], ['icon-512.png', 512, false], ['icon-maskable-512.png', 512, true]]) {
    await p.setViewportSize({ width: size, height: size });
    await p.setContent(`<style>html,body{margin:0;background:transparent}</style><img src="data:image/svg+xml;base64,${Buffer.from(svg(pad)).toString('base64')}" width="${size}" height="${size}">`);
    await p.screenshot({ path: path.join(__dirname, '..', 'icons', name), omitBackground: true });
  }
  await b.close();
})();
