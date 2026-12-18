/**
 * The online parts of the dialog "Continue this game?": the line that names the game that was opened (with the AI mark of the shown ply), the line after a reload with "Go online", and "Challenge a contact".
 *
 * Origin: UI spec, flow 11 (states 11.1, 11.5, 11.6, 11.10; 12.8) and "`StartDialog` in the eager shell", item 2 (ContinueOnline calls `probeConsent()` itself; while the local tier loads and in an offline build the slot
 * is empty); "The help levels of an opened game"; the game spec, "Continuing a position" (the dialog shows "Challenge a contact" only while the online mode is on) and "Reload, other tabs and suspended games" (the line
 * "Was this an online game? Go online to resume it."); criteria 49 and 51; the gallery (`11-continue.html`).
 * Rationale: the dialog is eager and knows nothing of the online mode; the local tier renders these parts into its slots. Each part probes the stored consent itself (a read of an existing database that sends nothing), and
 * renders nothing until the probe says that the mode is on with the current consent. The line after a reload shows only for a page that was reloaded (the gallery draws it for 11.10 and not for 11.5), and its button is the
 * activation click of owner decision D8: it calls `goOnline()` in its click handler and opens the lobby, which lists the game as suspended.
 * Limits: the dialog cannot know who played, so the line stands for any address that a reload brought back (the dialog of the page load, `fromPageLoad`); "reloaded" is the navigation type of the page (`reload`, or `back_forward` for a tab that the browser restored).
 */
import { useEffect, useState } from 'react';
import type { Variant } from '../../game/variant';
import { hrefOf } from '../../online-shell/routes';
import { probeConsent } from '../contacts/store.ts';
import { activation } from '../gate.ts';
import { useOnlineT } from '../i18n/index';
import { consentStatusOf } from './consent-status';
import { requestContinue } from './continue-request';
import { HelpMark } from './HelpLines';
import { Ico } from './icons';
import { goOnline } from './load-network';
import { openedGame } from './opened-game';
import { useActivationFailure } from './use-activation-failure';
import { stripViewOf } from './strip-state';

/** Whether the stored consent is current: `false` until the probe has answered, and where it fails. */
function useModeOn(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    probeConsent().then(
      (meta) => live && setOn(consentStatusOf(meta) === 'current'),
      () => live && setOn(false),
    );
    return () => {
      live = false;
    };
  }, []);
  return on;
}

/** "From your game with [name]" and, when the move that led to the shown position was made with AI help, the mark "AI". Only for the game that was opened from the list, by its address. */
export function ContinueSource({ address, ply }: { address: string; ply: number }): React.JSX.Element | null {
  const { t } = useOnlineT();
  const game = openedGame(address);
  if (!game) return null;
  return (
    <p className="ml-ol-source">
      <Ico name="branch" />
      <span>{t('online.continue.source', { name: game.sourceName })}</span>
      {ply > 0 && game.levels[ply - 1] === 2 && <HelpMark />}
    </p>
  );
}

const reloadedByDefault = (): boolean => {
  const entry = typeof performance !== 'undefined' && typeof performance.getEntriesByType === 'function' ? performance.getEntriesByType('navigation')[0] : undefined;
  const type = (entry as PerformanceNavigationTiming | undefined)?.type;
  return type === 'reload' || type === 'back_forward';
};

/**
 * "Was this an online game? Go online to resume it." with the button "Go online": a reloaded page, the online mode on, this tab not online. When the last activation click failed, the failure
 * stands in place of that line, with "Try again" (an activation click like "Go online"), or, for a shared origin, without a button (UI spec, "States the gallery does not draw").
 */
export function ContinueNotice({ reloaded, fromPageLoad = true }: { reloaded?: boolean; fromPageLoad?: boolean }): React.JSX.Element | null {
  const { t } = useOnlineT();
  const on = useModeOn();
  const failure = useActivationFailure();
  const wasReloaded = reloaded ?? reloadedByDefault();
  // the reload is of the page load: a dialog that a later navigation opened ('Open' of the list, Back, a pasted link) is not what the reload brought back
  if (!on || !wasReloaded || !fromPageLoad || activation().kind === 'online') return null;
  // the line that the strip would show for this failure: its title and detail, and its button, if any
  const failed = failure === null ? null : stripViewOf({ activation: activation(), connection: null, lobbyOnly: false, failure });
  return (
    <div className="ml-ol-msg" role="note">
      <Ico name="info" />
      <div className="ml-ol-msg__body">
        {failed ? (
          <>
            <p>{t(failed.titleKey)}</p>
            {failed.detailKey && <p>{t(failed.detailKey)}</p>}
          </>
        ) : (
          <p>{t('online.continue.reload_line')}</p>
        )}
        {(failed === null || failed.actions.length > 0) && (
          <div>
            <button
              type="button"
              className="ml-btn"
              onClick={() => {
                void goOnline(); // the activation click of this page load (owner decision D8): `goOnline()` calls `openOnline()` before its first await
                window.location.hash = hrefOf('lobby');
              }}
            >
              <Ico name="play" />
              <span>{t(failed ? 'online.strip.activation_failed.retry' : 'online.strip.go_online')}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

/** "Challenge a contact": only while the online mode is on. It stores the position and goes to the lobby; it connects nothing and sends nothing. */
export function ContinueChallenge({ moves, variant, ply, address }: { moves: readonly number[]; variant: Variant; ply: number; address?: string }): React.JSX.Element | null {
  const { t } = useOnlineT();
  const on = useModeOn();
  if (!on) return null;
  return (
    <button
      type="button"
      className="ml-btn"
      data-choice="link-challenge"
      onClick={() => {
        const seats = address === undefined ? undefined : openedGame(address)?.seats; // the seats of the game that this position was cut from, if the card remembered them
        requestContinue({ moves: moves.slice(0, ply), variant, ...(seats ? { seats } : {}) });
        window.location.hash = hrefOf('lobby');
      }}
    >
      <Ico name="userplus" />
      <span>{t('online.continue.challenge')}</span>
    </button>
  );
}
