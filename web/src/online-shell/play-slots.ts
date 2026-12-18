/**
 * The interface between the network tier and the eager components of the play screen: the slots that an online game fills, and the commands that the app lends back.
 *
 * Origin: UI spec docs/plans/2026-12-15-online-ui.spec.md, "Online parts inside eager components", rules 1 and 2 and the slot table (`PlaySlots`, `NO_PLAY_SLOTS`, `setPlaySlots`, `usePlaySlots`); criterion 84.
 * Rationale: the eager components place a part, a tier renders it; with every slot absent (offline, an offline build, before an online game loads) the screen is as it was before P6.
 * Limits: eager shell file. It holds no text and no online logic and no import from `web/src/online/` (the shell test forbids even types, so the few shapes below are declared here). Slots beyond the spec's
 * table (UI slice 4 found a need for each): `seatName` (the card "Players" names the co-player), `statusText` (the status line says why the board waits, state 8.13), `playMove` (the board's
 * moves go to `playLocal`, P5 rule 1), `reportHelp` (the play screen reports its help level, `setHelpLevel`), `newGame` (the question before "New game"), `game` (an online game owns the board),
 * and `actionBar` and `result` as plain nodes. The commands are the other way round: the app lends `continueHere` (open "Continue this game?" for the game on the board).
 */
import { useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import type { HelpLevel } from '../game/hints-policy';

export interface PlaySlots {
  /** Above the board: the game strip. */
  strip?: ReactNode;
  /** Below the action bar: the note of the strip's state. */
  note?: ReactNode;
  /** Next to each name in the card "Players": the help badge. */
  seatBadge?: (seat: number) => ReactNode;
  /** The name of a seat in the card "Players" (the co-player's name); `null` keeps the app's own name. */
  seatName?: (seat: number) => string | null;
  /** After the move with that index in the move list: the "AI" mark. */
  moveMark?: (index: number) => ReactNode;
  /** Below the move list: the line about the marks and the start position. */
  moveListNote?: ReactNode;
  /** In the card "Move guides": the line that says what the other players see. */
  guidesLine?: ReactNode;
  /** While `allowed` is false: no advantage strip and no "Explain this position"; `line` stands where the strip stands. */
  engineOutput?: { allowed: boolean; line: ReactNode };
  /** In place of the app's Undo in the action bar (and of the controls of the side column); the app's "New game" stays and asks first through `newGame`. */
  actionBar?: ReactNode;
  /** In place of the result card. */
  result?: ReactNode;
  /** Among the children of the menu (and in the side column): "Continue from here". */
  menuRows?: ReactNode;
  /** The status line: why the board waits, or whose move it is. Absent: the app's own text. */
  statusText?: string;
  /** The board takes no move (state 8.13: the two apps check that both boards match; a finished game): it carries the inert class, and the status line says why. */
  boardInert?: boolean;
  /** The board's moves go here, not to `controller.play`. */
  playMove?: (move: number) => Promise<void>;
  /** The play screen reports the help level its guide level shows; the promise resolves after a raise is stored. */
  reportHelp?: (level: HelpLevel) => Promise<void>;
  /** "New game" asks first while a game is live: the app's own action is `proceed`. */
  newGame?: (proceed: () => void) => void;
  /** One sentence for the page's one polite region, once per change of state (a phase change, a co-player's help level, "Link copied"); the play screen says it when it changes. */
  announcement?: string;
  /** An online game owns the board; `live` while it has not ended (the phases `starting` to `waiting-for-opponent`). */
  game?: { live: boolean };
}

// `@__PURE__`: without it the bundler keeps the call `Object.freeze({})` and with it a byte of this file in an offline build (criterion 11; `analyse.mjs --offline` checks it)
export const NO_PLAY_SLOTS: PlaySlots = /* @__PURE__ */ Object.freeze({});

let current: PlaySlots = NO_PLAY_SLOTS;
const listeners = new Set<() => void>();
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The network tier sets the slots while an online game is loaded and passes `null` when the game leaves the screen. */
export function setPlaySlots(slots: PlaySlots | null): void {
  current = slots ?? NO_PLAY_SLOTS;
  for (const l of [...listeners]) l();
}

/** The record that is set now (tests read it; the screens use `usePlaySlots`). */
export const currentPlaySlots = (): PlaySlots => current;

/** The current record, for `App` (it passes it to `PlayScreen` as the prop `slots`). */
export function usePlaySlots(): PlaySlots {
  return useSyncExternalStore(subscribe, () => current, () => NO_PLAY_SLOTS);
}

/** What the app lends to the network tier: the commands that only the app can run. */
export interface PlayCommands {
  /** Opens "Continue this game?" for the position on the board (the over card's "Continue from here"). */
  continueHere?: () => void;
  /** Opens "Continue this game?" for the game address (moves and variant) that the desync card hands over: its two buttons, at the common position and at the side's own (UI spec, state 8.12). */
  continueAt?: (address: string) => void;
}
let commands: PlayCommands = {};
export const setPlayCommands = (c: PlayCommands): void => void (commands = c);
export const playCommands = (): PlayCommands => commands;
