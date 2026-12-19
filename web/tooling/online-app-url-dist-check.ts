// The check 6d of `scripts/web/build.zsh` for the link to the online version: `node tooling/online-app-url-dist-check.ts <dist>`. It reads ML_ONLINE_APP_URL from the environment, prints each problem
// to stderr and exits 1 when there is one (rules and limits: online-app-url-dist.ts).
import { scanDistForOnlineAppLink } from './online-app-url-dist.ts';

const dist = process.argv[2];
if (dist === undefined) {
  console.error('usage: node tooling/online-app-url-dist-check.ts <dist>');
  process.exit(2);
}
const raw = process.env.ML_ONLINE_APP_URL;
const { problems, files, bytes } = scanDistForOnlineAppLink(dist, raw);
if (problems.length > 0) {
  for (const p of problems) console.error(`web:build: ${p}`);
  process.exit(1);
}
const what = raw === undefined || raw === '' ? 'no address: the build holds nothing of the link' : 'the address stands only as the url of the anchor, in JavaScript, and nowhere else';
console.error(`web:build: link to the online version ok (${files} files, ${bytes} bytes; ${what})`);
