// Checks of review round 2: Challenge buttons, live regions, strips, Go offline, inert board.
const { chromium } = require(require('path').resolve(__dirname, '../../../node_modules/playwright'));
const dir = require('path').resolve(__dirname, '..');
const fs = require('fs');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 600, height: 900 } });
  const files = fs.readdirSync(dir).filter(f => /^\d\d-.*\.html$/.test(f));
  const rows = [];
  for (const f of files) {
    await p.goto(`file://${dir}/${f}?lang=en&view=phone`);
    rows.push(...await p.evaluate(() => [...document.querySelectorAll('.mock-frame')].map(fr => {
      const d = fr.querySelector('.mock-device');
      const vis = el => el.checkVisibility();
      const btns = [...d.querySelectorAll('button')].filter(vis).map(x => x.innerText.trim().replace(/\s+/g, ' '));
      const live = [...d.querySelectorAll('[role=status],[aria-live]')].filter(x => x.closest('.ml-ol-conn'));
      const liveWithButton = [...d.querySelectorAll('[role=status]')].filter(x => x.querySelector('button')).length;
      return { id: fr.dataset.state, challenge: btns.filter(x => /^Challenge/.test(x)).length,
        strip: !!d.querySelector('.ml-ol-conn'), goOffline: btns.includes('Go offline'), reconnect: btns.includes('Reconnect'),
        liveInStrip: live.length, liveWithButton, inertAttr: !!d.querySelector('.ml-board[inert]'), greyed: !!d.querySelector('.is-inert'),
        pres: [...d.querySelectorAll('.ml-ol-presence')].filter(vis).map(x => x.innerText.trim()).slice(0, 2).join('|') };
    })));
  }
  for (const r of rows) console.log(JSON.stringify(r));
  await b.close();
})();
