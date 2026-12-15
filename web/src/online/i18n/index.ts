/**
 * The lazy catalogs of the online mode and their typed lookup.
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, "Texts and languages", rules 2 to 6, and gap G9 (`I18n.t` takes only the keys of the eager
 * catalogs, has no plural rule and no typed lookup for a loaded catalog). The lookup lives here and not in `I18n`: `web/src/i18n/` is eager, and
 * nothing of the online texts may reach an eager chunk (criterion 72).
 * Rationale: a typed key makes a missing text a compile error; the fallback to English means that no screen ever shows an empty string (rule 4).
 * Limits: the active language comes from `i18n` of `web/src/i18n/i18n.ts` (switch and storage stay there). A plural form is chosen with `Intl.PluralRules` only.
 */
import { useSyncExternalStore } from 'react';
import { i18n } from '../../i18n/i18n';
import de from './de.json';
import en from './en.json';

export type OnlineKey = keyof typeof en;
export type Language = 'en' | 'de';
type Values = Record<string, string | number>;

// Compile-time check that both catalogs have the same key set (as `catalogsMatch` in web/src/i18n/keys.ts).
type SameKeys<A, B> = [keyof A] extends [keyof B] ? ([keyof B] extends [keyof A] ? true : never) : never;
export const onlineCatalogsMatch: SameKeys<typeof en, typeof de> = true;

/** The base of every key that has the forms `.one` and `.other` (rule 5): `online.saved.swept` for `online.saved.swept.one`. */
export type PluralBase = { [K in OnlineKey]: K extends `${infer B}.one` ? B : never }[OnlineKey];

export const onlineCatalogs: Record<Language, Record<OnlineKey, string>> = { en, de };

const fill = (text: string, values?: Values): string =>
  values ? text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole)) : text;

/** A lookup over two catalogs: the language asked, then English, then the key. A missing or empty text never comes back empty (rule 4, criterion 73). */
export function createTranslator<K extends string>(catalogs: Record<Language, Partial<Record<K, string>>>) {
  const translateIn = (language: Language, key: K, values?: Values): string => {
    const own = catalogs[language][key];
    const text = own !== undefined && own.trim() !== '' ? own : catalogs.en[key];
    return fill(text !== undefined && text.trim() !== '' ? text : key, values);
  };
  /** The form of `Intl.PluralRules(language).select(n)`, with `{n}` and the other values filled in. Without that form the other one answers. */
  const translatePlural = (language: Language, base: string, n: number, values?: Values): string => {
    const form = new Intl.PluralRules(language).select(n);
    const key = (`${base}.${form === 'one' ? 'one' : 'other'}`) as K;
    return translateIn(language, key, { ...values, n });
  };
  return { translateIn, translatePlural };
}

const real = createTranslator<OnlineKey>(onlineCatalogs);
export const translateIn: (language: Language, key: OnlineKey, values?: Values) => string = real.translateIn;
export const translatePlural: (language: Language, base: PluralBase, n: number, values?: Values) => string = real.translatePlural;

/** Re-renders when the language changes; the language is the one of the app (`i18n`). */
export function useOnlineT(): {
  t: (key: OnlineKey, values?: Values) => string;
  tn: (base: PluralBase, n: number, values?: Values) => string;
  language: Language;
  formatNumber: (n: number) => string;
} {
  const language = useSyncExternalStore(
    (listener) => i18n.subscribe(listener),
    () => i18n.current,
  );
  return {
    t: (key, values) => real.translateIn(language, key, values),
    tn: (base, n, values) => real.translatePlural(language, base, n, values),
    language,
    formatNumber: i18n.formatNumber,
  };
}
