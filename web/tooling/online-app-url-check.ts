// The guard of `scripts/web/build.zsh` for ML_ONLINE_APP_URL: `node tooling/online-app-url-check.ts`. It reads the variable from the environment, prints each problem to stderr and
// exits 1 when there is one. The rules are `onlineAppUrlProblems()` of online-app-url.ts (origin and limits there). `vite.config.ts` applies the same rule, so a direct `vite build` fails as well;
// this check only stops the script early, before the typecheck and the model copy.
import { onlineAppUrlProblems } from './online-app-url.ts';

const raw = process.env.ML_ONLINE_APP_URL;
const problems = onlineAppUrlProblems(raw);
if (problems.length > 0) {
  console.error(`web:build: ML_ONLINE_APP_URL ${JSON.stringify(raw)} is invalid:`);
  for (const p of problems) console.error(`web:build:   - ${p}`);
  process.exit(1);
}
