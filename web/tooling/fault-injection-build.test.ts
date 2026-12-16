/**
 * The image build of the fault-injection harness (test/fault-injection/Dockerfile, stage `web-build`) must hold every file outside web/ that the production build reads.
 * Oracle: the build fails without it, measured on 2026-12-16 with `run.zsh build`: "ENOENT: no such file or directory, open '/repo/docs/online-privacy-page.md'" from the
 * Vite plugin `marble-lantern-privacy-values` (tooling/privacy-values.ts, the path `../../docs/online-privacy-page.md` from web/tooling), which a warning of the PWA plugin
 * ("dist/engines/engines.json is missing") then hid. The context is cut by Dockerfile.dockerignore (`*` and then `!path` for what the images need).
 * Contribution: closes no branch (a Dockerfile has none); it pins the one file outside web/ and signal/src that the build reads, so that a build failure of the image shows here first.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (rel: string): string => readFileSync(new URL(`../../${rel}`, import.meta.url), 'utf8');
// matches:  const DEFAULT_MD = fileURLToPath(new URL('../../docs/online-privacy-page.md', import.meta.url));   ->  docs/online-privacy-page.md
const privacyPage = /new URL\('\.\.\/\.\.\/(?<path>docs\/[^']+)', import\.meta\.url\)/.exec(read('web/tooling/privacy-values.ts'))?.groups?.['path'];

describe('fault-injection image build: files outside web/ that the production build reads', () => {
  it('the plugin of the privacy values reads a file of docs/ (the premise of the other checks)', () => {
    expect(privacyPage).toBe('docs/online-privacy-page.md');
  });

  it('the stage web-build copies it to /repo/docs, where the plugin looks for it', () => {
    const stage = /^FROM .* AS web-build$(?<body>[\s\S]*?)^FROM /m.exec(read('test/fault-injection/Dockerfile'))?.groups?.['body'] ?? '';
    expect(stage, 'stage web-build of the Dockerfile').toContain('WORKDIR /repo/web');
    expect(stage).toMatch(new RegExp(`^COPY ${privacyPage} /repo/${privacyPage}$`, 'm'));
  });

  it('the build context lets it through (Dockerfile.dockerignore excludes everything else by `*`)', () => {
    const lines = read('test/fault-injection/Dockerfile.dockerignore').split('\n');
    expect(lines).toContain('*');
    expect(lines).toContain(`!${privacyPage}`);
  });
});
