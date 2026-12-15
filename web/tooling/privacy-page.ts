/**
 * The parser of `docs/online-privacy-page.md` (layer 3 of ADR 0007) for the Vite plugin `privacy-values.ts`, and the placeholder rules.
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, "Texts and languages", rule 10; the file's own section "For maintainers" (placeholders in angle
 * brackets are the operator's details, values in square brackets are filled in by the app).
 * Rationale: the page is one source for two readers, the maintainers and the app; a parser that knows only the shapes the file uses (headings `### n. title`,
 * paragraphs, bullet lists, tables) is small enough to check against the file.
 * Limits: no other Markdown. A line that starts with `- ` is one list item (the file has no continued items); a table row is one line.
 */
export type Block = { t: 'p'; text: string } | { t: 'ul'; items: string[] } | { t: 'table'; head: string[]; rows: string[][] };
export interface PageSection {
  n: number;
  title: string;
  blocks: Block[];
  /** The Markdown of the section from its heading line to the line before the next heading: the consent hash covers it. */
  raw: string;
}
export type PrivacyPage = { en: PageSection[]; de: PageSection[] };
/** The values file of `ML_PRIVACY_VALUES_FILE`: placeholder in angle brackets to its text in each language. */
export type PrivacyValues = Record<string, { en: string; de: string }>;

const LANGUAGE_HEADING: Record<string, 'en' | 'de'> = { English: 'en', Deutsch: 'de' };

const cells = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());

function blocksOf(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = (): void => {
    if (para.length > 0) blocks.push({ t: 'p', text: para.join(' ') });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === '') {
      flush();
    } else if (line.startsWith('- ')) {
      flush();
      const last = blocks[blocks.length - 1];
      if (last?.t === 'ul') last.items.push(line.slice(2));
      else blocks.push({ t: 'ul', items: [line.slice(2)] });
    } else if (line.startsWith('|')) {
      flush();
      const head = cells(line);
      const rows: string[][] = [];
      i += 1; // the separator line `|---|---|`
      while (i + 1 < lines.length && lines[i + 1]!.startsWith('|')) rows.push(cells(lines[++i]!));
      blocks.push({ t: 'table', head, rows });
    } else {
      para.push(line.trim());
    }
  }
  flush();
  return blocks;
}

export function parsePrivacyPage(md: string): PrivacyPage {
  const page: PrivacyPage = { en: [], de: [] };
  let lang: 'en' | 'de' | null = null;
  let current: { n: number; title: string; lines: string[] } | null = null;
  const close = (): void => {
    if (current && lang) {
      while (current.lines.length > 0 && current.lines[current.lines.length - 1]!.trim() === '') current.lines.pop();
      page[lang].push({ n: current.n, title: current.title, blocks: blocksOf(current.lines.slice(1)), raw: current.lines.join('\n') });
    }
    current = null;
  };
  for (const line of md.split('\n')) {
    const h2 = /^## (.+)$/.exec(line);
    if (h2) {
      close();
      lang = LANGUAGE_HEADING[h2[1]!.trim()] ?? null; // "For maintainers" and every other heading: outside the page
      continue;
    }
    if (lang === null) continue;
    const h3 = /^### (\d+)\. (.+)$/.exec(line);
    if (h3) {
      close();
      current = { n: Number(h3[1]), title: h3[2]!.trim(), lines: [line] };
      continue;
    }
    current?.lines.push(line);
  }
  close();
  return page;
}

/** Every placeholder in angle brackets, `<operator name>`: lower-case words and spaces only, so that `1 < 2 > 0` and `<b>` do not count. */
export function placeholdersOf(text: string): string[] {
  return text.match(/<[a-z]+(?: [a-z]+)*>/g) ?? [];
}

/** Replaces each placeholder that has a value by its text in `lang`; a placeholder without a value stays as it stands. */
export function applyValues(text: string, lang: 'en' | 'de', values: PrivacyValues): string {
  return text.replace(/<[a-z]+(?: [a-z]+)*>/g, (p) => values[p]?.[lang] ?? p);
}
