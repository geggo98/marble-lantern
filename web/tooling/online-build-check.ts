// The D12 guards of `scripts/web/build.zsh` for a build with a signal URL: `node tooling/online-build-check.ts`. It reads VITE_ML_SIGNAL_URL and BASE_PATH from the environment,
// prints each problem to stderr and exits 1 when there is one. The rules are `onlineBuildProblems()` of online-build-guard.ts (origin and limits there).
import { onlineBuildProblems } from './online-build-guard.ts';

const problems = onlineBuildProblems({ signalUrl: process.env.VITE_ML_SIGNAL_URL, basePath: process.env.BASE_PATH });
if (problems.length > 0) {
  for (const p of problems) console.error(`web:build: ${p}`);
  process.exit(1);
}
