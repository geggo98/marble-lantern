// 1) Target size of interactive elements (< 44x44 CSS px) in the phone frame.
// 2) Reflow: device at 320 px wide, and text at 200 % (root font-size) at 390 px: horizontal overflow and clipping.
const { chromium } = require(require('path').resolve(__dirname, '../../../node_modules/playwright'));
const fs = require('fs');
const path = require('path');
const dir = require('path').resolve(__dirname, '..');
const mode = process.argv[2] || 'targets';
const lang = process.argv[3] || 'en';
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 600, height: 900 } });
  const files = fs.readdirSync(dir).filter(f => /^\d\d-.*\.html$/.test(f));
  let total = 0;
  for (const f of files) {
    await page.goto('file://' + path.join(dir, f) + `?lang=${lang}&theme=light&view=phone`);
    if (mode === 'reflow320') await page.addStyleTag({ content: '.mock-device{inline-size:320px !important}' });
    if (mode === 'text200') await page.addStyleTag({ content: 'html{font-size:200% !important}.mock-grid{grid-template-columns:390px !important}.mock-device{inline-size:390px !important}' });
    if (mode === 'spacing') await page.addStyleTag({ content: '.mock-device *{line-height:1.5 !important;letter-spacing:0.12em !important;word-spacing:0.16em !important}.mock-device p{margin-bottom:2em !important}' });
    await page.waitForTimeout(300);
    const r = await page.evaluate((mode) => {
      const out = []; let n = 0;
      document.querySelectorAll('.mock-frame').forEach(fr => {
        const dev = fr.querySelector('.mock-device'); const dr = dev.getBoundingClientRect();
        if (mode === 'targets') {
          dev.querySelectorAll('a,button,input,select,textarea,summary,[role=switch],[tabindex]').forEach(el => {
            if (!el.checkVisibility()) return; n++;
            const r = el.getBoundingClientRect();
            // a label wrapping or labelling an input enlarges the target
            let w = r.width, h = r.height;
            if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
              const lab = el.closest('label') || (el.id && document.querySelector(`label[for="${el.id}"]`));
              if (lab) { const lr = lab.getBoundingClientRect(); w = Math.max(w, lr.width); h = Math.max(h, lr.height); }
            }
            if (el.matches('.ml-ol-item__name')) { const li = el.closest('.ml-ol-item').getBoundingClientRect(); h = li.height; w = li.width; }
            if (w < 43.5 || h < 43.5) out.push({ id: fr.id, el: el.tagName + (el.className ? '.' + String(el.className).split(' ').join('.') : ''), txt: (el.innerText || el.getAttribute('aria-label') || el.value || '').trim().replace(/\s+/g, ' ').slice(0, 50), w: Math.round(w), h: Math.round(h) });
          });
        } else {
          n++;
          // overflow past the device edge
          if (dev.scrollWidth > dev.clientWidth + 1) out.push({ id: fr.id, kind: 'device-hscroll', sw: dev.scrollWidth, cw: dev.clientWidth });
          dev.querySelectorAll('*').forEach(el => {
            if (!el.checkVisibility() || el.closest('svg') || el.closest('.ml-visually-hidden')) return;
            const cs = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            if (r.right > dr.right + 1 && r.width > 0 && !el.closest('.ml-ol-chip__text')) {
              out.push({ id: fr.id, kind: 'past-edge', el: el.tagName + '.' + String(el.className).split(' ').join('.'), txt: (el.innerText || '').trim().slice(0, 40), by: Math.round(r.right - dr.right) });
            }
            if ((cs.overflowX === 'hidden' || cs.overflowX === 'clip') && el.scrollWidth > el.clientWidth + 1 && el.innerText.trim()) {
              out.push({ id: fr.id, kind: 'clipped', el: el.tagName + '.' + String(el.className).split(' ').join('.'), txt: el.innerText.trim().slice(0, 40), sw: el.scrollWidth, cw: el.clientWidth });
            }
            if (el.children.length === 0 && el.innerText && el.innerText.trim() && el.scrollWidth > el.clientWidth + 1 && cs.display !== 'inline' && cs.whiteSpace === 'nowrap') {
              out.push({ id: fr.id, kind: 'nowrap-overflow', el: el.tagName + '.' + String(el.className).split(' ').join('.'), txt: el.innerText.trim().slice(0, 40), sw: el.scrollWidth, cw: el.clientWidth });
            }
          });
        }
      });
      return { out, n };
    }, mode);
    total += r.n;
    // de-duplicate nested past-edge reports: keep the outermost per frame
    const seen = new Set();
    for (const o of r.out) { const k = o.id + o.kind + (o.txt || '').slice(0, 20) + (o.el || ''); if (seen.has(k)) continue; seen.add(k); console.log(f, JSON.stringify(o)); }
  }
  console.log('checked', total);
  await browser.close();
})();
