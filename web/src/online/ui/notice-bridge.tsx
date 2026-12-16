/**
 * Puts the notice of an incoming challenge into the shell while no lobby shows (state 7.10, criterion 30).
 *
 * Origin: UI spec, flow 7 (7.10) and "Components that show states of both tiers"; ADR 0007, row S19; the game spec: `incoming` holds at most one entry per contact.
 * Rationale: the challenge itself is answered in the lobby, where the dialog stands; the notice only says that one arrived and leads there ("Show") or declines it. The announcer gets the notice once.
 * The announcer: `onAnnounce` is the shell's `announceNotice` (`incoming-store.ts`); the notice holds no live region itself.
 * Limits: it follows the first entry of `incoming`; a second contact's challenge shows after the first has left. Network tier: it holds `games`.
 */
import { hrefOf } from '../../online-shell/routes';
import { requestLobby, setIncomingNotice } from '../../online-shell/incoming-store';
import type { OnlineGames } from '../game/index.ts';
import { IncomingChallengeNotice } from './IncomingChallenge';

export interface NoticeBridgeDeps {
  games: Pick<OnlineGames, 'view' | 'subscribe' | 'answer'>;
  contacts: () => Promise<readonly { id: string; name: string }[]>;
  onAnnounce?: (sentence: string) => void;
}

export function startNoticeBridge(deps: NoticeBridgeDeps): () => void {
  let live = true;
  let shown: string | null = null;
  let names: readonly { id: string; name: string }[] = [];
  const announced = new Set<string>(); // the notice mounts again when the lobby has shown in between: its sentence goes to the announcer once per challenge
  const sync = (): void => {
    if (!live) return;
    const e = deps.games.view().incoming[0];
    if (!e) {
      if (shown !== null) setIncomingNotice(null);
      shown = null;
      return;
    }
    if (shown === e.gameId) return;
    shown = e.gameId;
    const name = names.find((c) => c.id === e.contactId)?.name ?? '';
    setIncomingNotice(
      <IncomingChallengeNotice
        key={e.gameId}
        name={name}
        kind={e.kind}
        ply={e.start.length}
        answerBy={e.answerBy}
        onShow={() => {
          window.location.hash = hrefOf('lobby');
          requestLobby();
        }}
        onDecline={() => void deps.games.answer(e.contactId, false)}
        {...(deps.onAnnounce
          ? {
              onAnnounce: (sentence: string) => {
                if (announced.has(e.gameId)) return;
                announced.add(e.gameId);
                deps.onAnnounce?.(sentence);
              },
            }
          : {})}
      />,
    );
  };
  const off = deps.games.subscribe(() => {
    // the names are read when a challenge arrives, so that a contact added since then is known
    if (deps.games.view().incoming[0] && shown !== deps.games.view().incoming[0]!.gameId) {
      void deps.contacts().then(
        (c) => {
          names = c;
          sync();
        },
        () => sync(),
      );
    } else sync();
  });
  void deps.contacts().then(
    (c) => {
      names = c;
      sync();
    },
    () => sync(),
  );
  return () => {
    live = false;
    off();
    setIncomingNotice(null);
  };
}
