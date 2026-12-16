// Static checks of the screens of slice 2 (UI spec: criteria 19, 21, 23 and the rule on `style` of "Code splitting, network and build", rule 4).
// Oracle: criterion 21: "no online code calls `navigator.clipboard.read` or `readText`"; criterion 19: copy and share "act only on a tap" (the calls stand in handlers of the invite screen, through
// `contacts/share.ts`); ADR 0006, "Controls and markup": the own code is not selectable text (`user-select: none`); rule 4: "no inline `<style>` element and no `style` attribute in markup".
// The scans read the source with the TypeScript parser, so a comment or a string does not count; each is shown to see a planted violation before it scans the real files.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';

const SRC = resolve(process.cwd(), 'src');
const ONLINE = join(SRC, 'online');
const UI = join(ONLINE, 'ui');
const walk = (dir: string): string[] => readdirSync(dir).flatMap((n) => (statSync(join(dir, n)).isDirectory() ? walk(join(dir, n)) : [join(dir, n)]));
const product = (dir: string): string[] => walk(dir).filter((p) => /\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p) && !p.endsWith('.d.ts') && !/\/testing(\.ts|\/)/.test(p) && !p.endsWith('testkit.ts'));
const parse = (name: string, text: string): ts.SourceFile => ts.createSourceFile(name, text, ts.ScriptTarget.ES2022, true, name.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);

/** Property accesses `<anything>.clipboard.read` and `.readText`, and calls of `.read(`/`.readText(` on `clipboard`. */
function clipboardReads(sf: ts.SourceFile): string[] {
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isPropertyAccessExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'clipboard' && ['read', 'readText'].includes(n.name.text)) out.push(n.getText(sf));
    if (ts.isElementAccessExpression(n) && ts.isStringLiteral(n.argumentExpression) && ['read', 'readText'].includes(n.argumentExpression.text) && /clipboard/.test(n.expression.getText(sf))) out.push(n.getText(sf));
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}
/** Calls of `clipboard.writeText(` and `navigator.share(`: the copy and the share that only a tap may start. */
function copyOrShareCalls(sf: ts.SourceFile): string[] {
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isCallExpression(n)) {
      const t = n.expression.getText(sf);
      if (/clipboard\??\.writeText$|\bnav(igator)?\??\.share$/.test(t)) out.push(t);
    }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}
const styleAttributes = (sf: ts.SourceFile): string[] => {
  const out: string[] = [];
  const visit = (n: ts.Node): void => {
    if (ts.isJsxAttribute(n) && n.name.getText(sf) === 'style') out.push(n.getText(sf));
    if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) if (n.tagName.getText(sf) === 'style') out.push('<style>');
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
};

describe('criterion 21: the clipboard is never read', () => {
  it('finds a read where one stands (the scan can fail)', () => {
    expect(clipboardReads(parse('x.ts', 'const t = await navigator.clipboard.readText();'))).toEqual(['navigator.clipboard.readText']);
    expect(clipboardReads(parse('x.ts', 'navigator.clipboard.read()'))).toEqual(['navigator.clipboard.read']);
    expect(clipboardReads(parse('x.ts', "navigator.clipboard['readText']()"))).toEqual(["navigator.clipboard['readText']"]);
    expect(clipboardReads(parse('x.ts', 'navigator.clipboard.writeText(u); // readText'))).toEqual([]);
  });
  it('no source under web/src/online/ reads it, and the scan sees the files', () => {
    const all = product(ONLINE);
    expect(all.length).toBeGreaterThan(100);
    expect(all.flatMap((p) => clipboardReads(parse(p, readFileSync(p, 'utf8'))).map((h) => `${relative(SRC, p)}: ${h}`))).toEqual([]);
  });
});

describe('criterion 19: copy and share start in the screens of the invite only, through contacts/share.ts', () => {
  it('finds a call where one stands', () => {
    expect(copyOrShareCalls(parse('x.ts', 'await navigator.clipboard.writeText(u); navigator.share(d);'))).toEqual(['navigator.clipboard.writeText', 'navigator.share']);
  });
  it('only contacts/share.ts calls the browser functions', () => {
    const hits = product(ONLINE).flatMap((p) => copyOrShareCalls(parse(p, readFileSync(p, 'utf8'))).map(() => relative(ONLINE, p)));
    expect(hits).toEqual(['contacts/share.ts', 'contacts/share.ts']);
  });
  it('InviteOpen calls them only inside the functions that its buttons call (doCopy, doShare), never during render or in an effect', () => {
    const p = join(UI, 'InviteOpen.tsx');
    const sf = parse(p, readFileSync(p, 'utf8'));
    const where: string[] = [];
    const visit = (n: ts.Node, fn: string | null): void => {
      let next = fn;
      if (ts.isVariableDeclaration(n) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer))) next = n.name.getText(sf);
      if (ts.isCallExpression(n) && /copyInvite|shareInvite|props\.copy|props\.share/.test(n.expression.getText(sf))) where.push(`${n.expression.getText(sf)} in ${fn}`);
      ts.forEachChild(n, (c) => visit(c, next));
    };
    visit(sf, null);
    expect(where.length).toBeGreaterThanOrEqual(2);
    for (const w of where) expect(w).toMatch(/ in (doCopy|doShare)$/);
  });
});

describe('the markup of the screens of slice 2', () => {
  it('uses no style attribute and no style element (the policy has no style-src for them)', () => {
    expect(styleAttributes(parse('x.tsx', 'const a = <div style={{ color: "red" }} />;'))).toEqual(['style={{ color: "red" }}']);
    const hits = product(UI).flatMap((p) => styleAttributes(parse(p, readFileSync(p, 'utf8'))).map((h) => `${relative(SRC, p)}: ${h}`));
    expect(hits).toEqual([]);
  });
  it('the own code of the comparison is not selectable text (ADR 0006, "Controls and markup")', () => {
    const css = readFileSync(join(UI, 'online.css'), 'utf8');
    const rule = /\.ml-ol-code__digits\s*\{([^}]*)\}/.exec(css);
    expect(rule, 'the rule exists').not.toBeNull();
    expect(rule![1]).toMatch(/(^|[\s;])user-select:\s*none/);
    expect(rule![1]).toMatch(/-webkit-user-select:\s*none/);
  });
});
