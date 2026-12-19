// Words for the strength UI: the name of a slider position ("Easy+"), the readout of the adaptive mode, the style and the reason
// a game did not count. Pure functions of a translate function; no level name is written here, they come from the catalogs.
import type { PlayStyle } from '../concessions/profile';
import type { Translate, TextKey } from '../ui/texts';
import { NODE_LEVELS, levelKey } from '../ui/Panels';
import type { NoCountReason, StrengthView } from './manager';

/** The lowest position of the slider: the error-budget zone ends near -2.9 (adaptive/rungs.ts), so the track starts at -3. */
export const SLIDER_MIN = -3;
export const SLIDER_MAX = NODE_LEVELS.length - 1;

/** Name of the preset at or below a position, with a plus when the position is a quarter step or more above it; below level 1 a minus. "Easy+" at position 1.4. */
export function levelName(position: number, t: Translate): string {
  if (position < -0.25) return `${t(levelKey(0))}−`;
  const floor = Math.max(0, Math.min(SLIDER_MAX, Math.floor(position)));
  return position - floor >= 0.25 && floor < SLIDER_MAX ? `${t(levelKey(floor))}+` : t(levelKey(floor));
}

/** The number shown for a position: levels count from 1, so position 1.4 reads 2.4. One decimal in the language of the page. */
export const levelNumber = (position: number, language: string): string =>
  new Intl.NumberFormat(language, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(position + 1);

/** "currently level 2.4 (between Easy and Standard)". */
export function positionText(position: number, t: Translate, language: string): string {
  if (position < 0) return t('strength_pos_below', { name: t(levelKey(0)) });
  const nearest = Math.round(position);
  if (Math.abs(position - nearest) < 0.05) {
    const clamped = Math.min(nearest, SLIDER_MAX);
    return t('strength_pos_at', { level: String(clamped + 1), name: t(levelKey(clamped)) });
  }
  const low = Math.min(Math.floor(position), SLIDER_MAX - 1);
  return t('strength_pos_between', { level: levelNumber(position, language), low: t(levelKey(low)), high: t(levelKey(low + 1)) });
}

const STYLE_KEY: Record<PlayStyle, TextKey> = {
  classic: 'strength_style_classic',
  considerate: 'strength_style_considerate',
  cooperative: 'strength_style_cooperative',
};
export const styleName = (style: PlayStyle, t: Translate): string => t(STYLE_KEY[style]);

const REASON_KEY: Record<NoCountReason, TextKey> = {
  manual: 'result_nc_manual', net: 'result_nc_net', server: 'result_nc_server', hotseat: 'result_nc_hotseat', guest: 'result_nc_guest', loaded: 'result_nc_loaded',
  swapped: 'result_nc_swapped', changed: 'result_nc_changed', undecided: 'result_nc_undecided', three: 'result_nc_three', other: 'result_nc_other',
};
export const reasonText = (reason: NoCountReason, t: Translate): string => t(REASON_KEY[reason]);

/** The share of games the adaptive mode aims for, as text: "50 %" (two players) or "33 %" (three players). */
export const goalText = (target: number): string => `${Math.round(target * 100)} %`;

export type StrengthLine = { kind: 'next' | 'recent' | 'not-counted'; text: string };

/**
 * The lines of the result card: what the game did to the rating ("Next game: slightly stronger", and from 10 counted games "Recent games: 11 of
 * 20 won"), or why it did not count. None for a person who set the strength by hand (they did not ask for a rating), and none without a report.
 */
export function resultLines(view: StrengthView, t: Translate, n: (v: number) => string): StrengthLine[] | undefined {
  const report = view.report;
  if (!report || view.settings.mode === 'manual') return undefined;
  if (!report.counted) return [{ kind: 'not-counted', text: reasonText(report.reason ?? 'other', t) }];
  const lines: StrengthLine[] = [
    { kind: 'next', text: t(report.direction === 'stronger' ? 'result_next_stronger' : report.direction === 'weaker' ? 'result_next_weaker' : 'result_next_same') },
  ];
  if (view.recent) lines.push({ kind: 'recent', text: t('result_recent', { n: n(view.recent.n), won: n(view.recent.won) }) });
  return lines;
}
