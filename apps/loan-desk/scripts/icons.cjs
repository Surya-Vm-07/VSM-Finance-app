// One-off: renders the app icons into icons/ with the preinstalled Playwright Chromium.
// The PNGs are committed; run this only when the icon design changes.
const { chromium } = require('playwright');
const path = require('node:path');
const svg = (pad) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
  <rect width="512" height="512" rx="${pad ? 0 : 112}" fill="#2b4c8c"/>
  <g transform="translate(256 256) scale(${pad ? 0.72 : 1}) translate(-256 -256)">
    <path d="M136 150h62l58 156 58-156h62l-92 222h-56z" fill="#ffffff"/>
    <rect x="150" y="392" width="212" height="18" rx="9" fill="#ffe599"/>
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
