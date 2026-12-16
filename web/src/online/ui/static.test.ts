// Static checks of the local tier and of the shell (UI spec: "Code splitting, network and build", rules 1 to 3; criteria 12, 57, 84 and 85).
// Oracle: the spec. Rule 2: "The local tier contains no WebSocket, RTCPeerConnection, fetch, XMLHttpRequest, EventSource or sendBeacon"; criterion 12: "The local tier names no network API, imports
// nothing from web/src/online/game/index.ts, and calls openStore() only from a click handler"; criterion 57: "No string literal stands in JSX text or in aria-label, title, alt under web/src/online/ui/";
// criterion 85: "no other module calls openOnline()"; criterion 84: "a static test finds no import from web/src/online/ in the eager components"; the tier table of "Code splitting" for what
// belongs to the network tier. The scans read the source with the TypeScript parser, so a comment or a string does not count as an import or a call.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';

const SRC = resolve(process.cwd(), 'src');
const UI = join(SRC, 'online/ui');
const SHELL = join(SRC, 'online-shell');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? (n === 'testing' ? [] : files(p)) : [p];
  });
}
const isTest = (p: string): boolean => /\.test\.tsx?$/.test(p);
const product = (dir: string): string[] => files(dir).filter((p) => /\.tsx?$/.test(p) && !isTest(p) && !p.endsWith('.d.ts'));
const parse = (p: string): ts.SourceFile => ts.createSourceFile(p, readFileSync(p, 'utf8'), ts.ScriptTarget.ES2022, true, p.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

interface Imp { spec: string; typeOnly: boolean; dynamic: boolean }
function importsOf(sf: ts.SourceFile): Imp[] {
  const out: Imp[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier)) {
      const c = n.importClause;
      const typeOnly = !!c && (c.isTypeOnly || (!c.name && !!c.namedBindings && ts.isNamedImports(c.namedBindings) && c.namedBindings.elements.length > 0 && c.namedBindings.elements.every((e) => e.isTypeOnly)));
      out.push({ spec: n.moduleSpecifier.text, typeOnly, dynamic: false });
    } else if (ts.isExportDeclaration(n) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      out.push({ spec: n.moduleSpecifier.text, typeOnly: n.isTypeOnly, dynamic: false });
    } else if (ts.isCallExpression(n) && n.expression.kind === ts.SyntaxKind.ImportKeyword && n.arguments[0] && ts.isStringLiteral(n.arguments[0])) {
      out.push({ spec: n.arguments[0].text, typeOnly: false, dynamic: true });
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}
function resolveSpec(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(from), spec);
  for (const c of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')]) {
    try {
      if (statSync(c).isFile()) return c;
    } catch {
      /* next */
    }
  }
  return null;
}
/** The files that the static imports (no dynamic import, no type-only import) of `entry` reach. */
function closure(entry: string): Set<string> {
  const seen = new Set<string>();
  const walk = (f: string): void => {
    if (seen.has(f)) return;
    seen.add(f);
    for (const i of importsOf(parse(f))) {
      if (i.dynamic || i.typeOnly) continue;
      const r = resolveSpec(f, i.spec);
      if (r) walk(r);
    }
  };
  walk(entry);
  return seen;
}

describe('criterion 57: no string literal in JSX text or in aria-label, title, alt under web/src/online/ui', () => {
  function literals(sf: ts.SourceFile): string[] {
    const bad: string[] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isJsxText(n) && n.text.trim() !== '') bad.push(`text "${n.text.trim()}"`);
      if (ts.isJsxAttribute(n) && ['aria-label', 'title', 'alt', 'placeholder'].includes(n.name.getText())) {
        const v = n.initializer;
        if (v && ts.isStringLiteral(v)) bad.push(`${n.name.getText()}="${v.text}"`);
        if (v && ts.isJsxExpression(v) && v.expression && (ts.isStringLiteral(v.expression) || ts.isNoSubstitutionTemplateLiteral(v.expression))) bad.push(`${n.name.getText()}={"${v.expression.text}"}`);
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
    return bad;
  }
  it('finds a literal where one stands (the scan can fail)', () => {
    const sf = ts.createSourceFile('x.tsx', 'const a = <p title="Hi" aria-label={"x"}>Hello {t("k")}</p>;', ts.ScriptTarget.ES2022, true, ts.ScriptKind.TSX);
    expect(literals(sf)).toEqual(['title="Hi"', 'aria-label={"x"}', 'text "Hello"']);
  });
  it('finds none in the components', () => {
    const tsx = product(UI).filter((p) => p.endsWith('.tsx'));
    expect(tsx.length).toBeGreaterThanOrEqual(15);
    const all = tsx.flatMap((p) => literals(parse(p)).map((l) => `${relative(SRC, p)}: ${l}`));
    expect(all).toEqual([]);
  });
});

describe('criterion 12: the local tier', () => {
  const NETWORK_API = /\b(WebSocket|RTCPeerConnection|XMLHttpRequest|EventSource|sendBeacon)\b|\bfetch\s*\(/;
  const local = product(UI).filter((p) => !p.endsWith('network-entry.ts'));
  it('names no network API (rule 2)', () => {
    expect(local.length).toBeGreaterThanOrEqual(20);
    const hits = local.filter((p) => NETWORK_API.test(readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''))).map((p) => relative(SRC, p));
    expect(hits).toEqual([]);
    expect(NETWORK_API.test('new WebSocket(u)')).toBe(true);
    expect(NETWORK_API.test('await fetch (u)')).toBe(true);
  });
  it('imports nothing from web/src/online/game/index.ts and nothing of the pairing runner, except the network entry', () => {
    const bad = local.flatMap((p) => importsOf(parse(p)).filter((i) => !i.typeOnly && /(^|\/)game\/index(\.ts)?$|pairing-runner|pairing-machine|\/transport\//.test(i.spec)).map((i) => `${relative(SRC, p)}: ${i.spec}`));
    expect(bad).toEqual([]);
  });
  it('calls openStore() in one module only, settings-write.ts, whose function a click handler calls', () => {
    const callers = product(UI).filter((p) => /\bopenStore\s*\(/.test(readFileSync(p, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, ''))).map((p) => relative(UI, p));
    expect(callers).toEqual(['settings-write.ts']);
  });
  it('the static import closure of local-entry.ts holds no source of the network tier', () => {
    const entry = join(UI, 'local-entry.ts');
    const reached = [...closure(entry)].map((p) => relative(SRC, p));
    expect(reached.length).toBeGreaterThan(30); // the closure is read, not empty
    expect(reached).toContain('online/contacts/store.ts');
    const network = reached.filter((p) => /^online\/(transport\/|contacts\/(pairing-runner|pairing-machine|qr|invite)\.ts|game\/(?!levels\.ts|address\.ts)|ui\/network-entry\.ts)/.test(p));
    expect(network).toEqual([]);
  });
  it('the network entry reaches the pairing runner and the online game (so the build check finds the tier)', () => {
    const reached = [...closure(join(UI, 'network-entry.ts'))].map((p) => relative(SRC, p));
    expect(reached).toContain('online/contacts/pairing-runner.ts');
    expect(reached).toContain('online/game/index.ts');
  });
});

describe('criterion 85: one caller of openOnline()', () => {
  it('only load-network.ts calls it, besides the gate that defines it', () => {
    const callers = product(SRC)
      .filter((p) => !p.endsWith('.d.ts'))
      .filter((p) => {
        let found = false;
        const visit = (n: ts.Node): void => {
          if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'openOnline') found = true;
          ts.forEachChild(n, visit);
        };
        visit(parse(p));
        return found;
      })
      .map((p) => relative(SRC, p))
      .sort();
    expect(callers).toEqual(['online/ui/load-network.ts']);
  });
});

describe('the eager shell (rule 1; criteria 11 and 84)', () => {
  const deep = (spec: string): boolean => /(^|\/)online\//.test(spec) && !/online-shell/.test(spec);
  it('the shell imports nothing from web/src/online/ except the one dynamic import of the local tier, and no type of it', () => {
    const shell = product(SHELL);
    expect(shell.length).toBeGreaterThanOrEqual(9);
    const found = shell.flatMap((p) => importsOf(parse(p)).filter((i) => deep(i.spec)).map((i) => `${relative(SRC, p)}: ${i.spec}${i.dynamic ? ' (dynamic)' : ''}`));
    expect(found).toEqual(['online-shell/load-local.ts: ../online/ui/local-entry (dynamic)']);
  });
  it('the eager components of the app import nothing from web/src/online/ (they reach the shell only)', () => {
    for (const f of ['app/App.tsx', 'app/PlayScreen.tsx', 'ui/Chrome.tsx', 'ui/Panels.tsx', 'ui/Menu.tsx', 'ui/GuideSettings.tsx', 'ui/StartDialog.tsx', 'ui/ActionBar.tsx']) {
      const bad = importsOf(parse(join(SRC, f))).filter((i) => deep(i.spec));
      expect(bad, f).toEqual([]);
    }
  });
});
