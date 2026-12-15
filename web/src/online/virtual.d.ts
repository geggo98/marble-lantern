// The virtual module of web/tooling/privacy-values.ts: the sections of docs/online-privacy-page.md, one list per language, with the operator's details filled in at build time.
declare module 'virtual:privacy-page' {
  type Block = { t: 'p'; text: string } | { t: 'ul'; items: string[] } | { t: 'table'; head: string[]; rows: string[][] };
  interface Section { n: number; title: string; blocks: Block[] }
  const page: { en: Section[]; de: Section[] };
  export default page;
}
