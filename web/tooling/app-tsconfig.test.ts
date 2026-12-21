// Origin: the Hilla production build failed with 194 TS errors on feat/online-mode (2026-12-21) because app/tsconfig.json (the checker of the server engines build) lacked options and declaration files of the web config.
// Expected values: web/tsconfig.app.json is the stand-in for app/tsconfig.json (its own "//" note); every option that changes what the type checker reports must be equal in both, and the app must see every ambient declaration file of web/src.
// Contributes no coverage (config check).
import { readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const webRoot = fileURLToPath(new URL('..', import.meta.url));
const appRoot = resolve(webRoot, '../app');

function parsed(configPath: string): ts.ParsedCommandLine {
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  if (read.error) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, '\n'));
  return ts.parseJsonConfigFileContent(read.config, ts.sys, resolve(configPath, '..'), undefined, configPath);
}

function declarationFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return declarationFiles(full);
    return name.endsWith('.d.ts') ? [full] : [];
  });
}

/** Options that change which diagnostics the checker reports for web/src (not emit, paths or decorators). */
const CHECKING_OPTIONS = [
  'strict',
  'noUncheckedIndexedAccess',
  'noImplicitOverride',
  'noImplicitReturns',
  'allowImportingTsExtensions',
  'isolatedModules',
  'resolveJsonModule',
  'jsx',
  'moduleResolution',
] as const;

describe('app/tsconfig.json checks web/src like web/tsconfig.app.json', () => {
  const app = parsed(resolve(appRoot, 'tsconfig.json'));
  const web = parsed(resolve(webRoot, 'tsconfig.app.json'));

  for (const option of CHECKING_OPTIONS) {
    it(`sets ${option} like the web config`, () => {
      expect(app.options[option]).toEqual(web.options[option]);
    });
  }

  it('lists every ambient declaration file of web/src', () => {
    const wanted = declarationFiles(resolve(webRoot, 'src')).map((f) => relative(appRoot, f)).sort();
    const seen = new Set(app.fileNames.map((f) => relative(appRoot, f)));
    expect(wanted.filter((f) => !seen.has(f))).toEqual([]);
  });
});
