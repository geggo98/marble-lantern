/**
 * The page of the finished games (`#/online/games`): the list of the games that the device holds, with Open, Copy link and Delete, the undo of one deleted game, "Delete all finished games", the notice of the sweep
 * and the empty list.
 *
 * Origin: UI spec, flow 12 (states 12.1 to 12.6) and "Saved games without the online mode" (rules 1 to 6); criteria 44 to 49, 53 and 79; the gallery (`12-saved.html`); ADR 0007, W-GAMES and "Controls", row "Saved games".
 * Rationale: the list reads the device only (`readSavedGames()`), so it works offline, with the online mode off and in a follower tab: it sends no request and loads nothing of the network tier. "Delete" removes the row at once
 * and writes the deletion when the player leaves the list, deletes another game or opens one; "Undo" brings the row back and writes nothing. Nothing is written in `pagehide`: a page that closes first keeps the game, which
 * the sweep removes later anyway. The notice has no timer (SC 2.2.1).
 * Limits: a record that the store cannot read is not listed (the store returns valid records only). The announcer is the page's own (`onAnnounce`); the page has no live region of its own (criterion 67).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../../ui/texts';
import { hrefOf } from '../../online-shell/routes';
import { deleteAllSavedGames, deleteSavedGame, readSavedGames } from '../contacts/store.ts';
import { copyInvite } from '../contacts/share.ts';
import type { CopyOutcome } from '../contacts/share.ts';
import { gameAddress } from '../game/address.ts';
import { decodeLevels } from '../game/levels.ts';
import type { OnlineGameRecord } from '../game/types.ts';
import { useOnlineT } from '../i18n/index';
import type { OnlineKey } from '../i18n/index';
import { ConfirmDialog } from './ConfirmDialog';
import { Ico } from './icons';
import { rememberOpenedGame } from './opened-game';
import { contactGone, endedDay, keptUntil, namesOf, pliesOf, resultNameOf, resultOf } from './saved-rows';
import type { RowResult } from './saved-rows';
import { formatDate, formatLocalTime } from './time';

export interface SavedGamesScreenProps {
  /** The connection strip, already built by the caller. */
  strip: React.ReactNode;
  /** A notice above the strip (an error of the device data). */
  notice?: React.ReactNode;
  onAnnounce: (sentence: string) => void;
  /** The number of games that the sweep of this page load deleted for storage pressure; the notice of state 12.5 shows when it is above 0. */
  swept?: number;
  /** Goes to the address of a game ("Open"); the default sets the fragment of the page. */
  navigate?: (address: string) => void;
  copy?: (url: string) => Promise<CopyOutcome>;
  /** Called after a deletion has been written (the lobby's count reads the device again). */
  onWritten?: () => void;
  now?: number;
  timeZone?: string;
}

/** The link of a game: the address of this page without its fragment, and the game address (moves and variant only) as the fragment. */
const linkOf = (address: string): string => `${window.location.origin}${window.location.pathname}${window.location.search}${address}`;

const RESULT_KEY: Record<Exclude<RowResult, 'limit' | 'no_moves'>, OnlineKey> = {
  won_you: 'online.saved.row.won_you',
  won_contact: 'online.saved.row.won_contact',
  opponent_resigned: 'online.saved.row.opponent_resigned',
  you_resigned: 'online.saved.row.you_resigned',
  left: 'online.saved.row.left',
  opponent_left: 'online.saved.row.opponent_left',
  desync: 'online.saved.row.desync',
  local_error: 'online.saved.row.local_error',
  undone: 'online.saved.row.undone',
  opponent_undid: 'online.saved.row.opponent_undid',
};

// "for the rest of the page load" is module memory: a browser that cannot copy is not asked again
let copyGone = false;
export function resetSavedCopyForTests(): void {
  copyGone = false;
}

interface Pending {
  record: OnlineGameRecord;
}

export function SavedGamesScreen(props: SavedGamesScreenProps): React.JSX.Element {
  const { t, tn, language } = useOnlineT();
  const eager = useT().t;
  const now = props.now ?? Date.now();
  const [records, setRecords] = useState<OnlineGameRecord[] | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [tips, setTips] = useState<Record<string, 'copied' | 'copy_failed'>>({});
  const [, bump] = useState(0);
  const [confirmAll, setConfirmAll] = useState(false);
  const live = useRef(true);
  const pendingRef = useRef<Pending | null>(null);
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const focusAfter = useRef<{ kind: 'undo' } | { kind: 'delete'; id: string } | { kind: 'empty' } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const onWritten = useRef(props.onWritten);
  onWritten.current = props.onWritten;

  useEffect(() => {
    live.current = true;
    void readSavedGames().then(
      (list) => live.current && setRecords((list ?? []).filter((r) => r.status === 'over')),
      () => live.current && setRecords([]),
    );
    const open = timers.current;
    return () => {
      live.current = false;
      for (const id of open.values()) clearTimeout(id);
      // leaving the list writes the pending deletion (the spec's rule 5); a page that closes before this keeps the game (rule 6)
      const p = pendingRef.current;
      pendingRef.current = null;
      if (p) void deleteSavedGame(p.record.id).then(() => onWritten.current?.(), () => undefined);
    };
  }, []);

  /** Writes the pending deletion now (another game is deleted, or one is opened). */
  const commit = useCallback(async (): Promise<void> => {
    const p = pendingRef.current;
    if (!p) return;
    pendingRef.current = null;
    setPending(null);
    setRecords((list) => list && list.filter((r) => r.id !== p.record.id));
    try {
      await deleteSavedGame(p.record.id);
    } catch {
      // the game stays on the device; the next visit shows it again
    }
    onWritten.current?.();
  }, []);

  useEffect(() => {
    const f = focusAfter.current;
    if (!f) return;
    if (f.kind === 'empty') {
      // after "Delete all": the button that held the focus has left the page with the last game; the heading of the empty list takes it (SC 2.4.3). Waits for the render that shows the empty list.
      const heading = root.current?.querySelector<HTMLElement>('[data-empty-heading]');
      if (!heading) return;
      focusAfter.current = null;
      heading.focus();
      return;
    }
    focusAfter.current = null;
    if (f.kind === 'undo') root.current?.querySelector<HTMLElement>('[data-undo]')?.focus();
    else root.current?.querySelector<HTMLElement>(`[data-delete="${f.id}"]`)?.focus();
  });

  const nameOf = (r: OnlineGameRecord): string => namesOf(r);
  const dayText = (r: OnlineGameRecord): { when: string; about: string } => {
    const at = r.end?.at ?? r.updatedAt;
    const time = formatLocalTime(at, language, props.timeZone);
    const date = formatDate(at, language, props.timeZone);
    const day = endedDay(at, now, props.timeZone);
    return { when: t(`online.saved.when.${day}` as OnlineKey, { time, date }), about: t(`online.saved.about.${day}` as OnlineKey, { time, date }) };
  };
  const resultText = (r: OnlineGameRecord): string => {
    const res = resultOf(r);
    if (res === 'limit') return eager('result_limit');
    if (res === 'no_moves') return eager('result_nomoves');
    return t(RESULT_KEY[res], { name: resultNameOf(r) });
  };

  const onDelete = async (r: OnlineGameRecord): Promise<void> => {
    await commit(); // deleting another game writes the first deletion
    const p = { record: r };
    pendingRef.current = p;
    setPending(p);
    focusAfter.current = { kind: 'undo' };
    props.onAnnounce(t('online.saved.deleted.text', { name: nameOf(r) }));
  };
  const onUndo = (): void => {
    const p = pendingRef.current;
    if (!p) return;
    pendingRef.current = null;
    setPending(null);
    focusAfter.current = { kind: 'delete', id: p.record.id };
    props.onAnnounce(t('online.saved.deleted.restored', { name: nameOf(p.record) }));
  };
  const onOpen = async (r: OnlineGameRecord): Promise<void> => {
    const address = gameAddress(r);
    const levels = decodeLevels(r.help, pliesOf(r)) ?? [];
    rememberOpenedGame({ address, levels, sourceName: nameOf(r) });
    const go = props.navigate ?? ((a: string) => void (window.location.hash = a));
    // the write of a pending deletion starts first; the navigation does not wait for it
    const done = commit();
    go(address);
    await done;
  };
  const onCopy = async (r: OnlineGameRecord): Promise<void> => {
    const result = await (props.copy ?? copyInvite)(linkOf(gameAddress(r)));
    clearTimeout(timers.current.get(r.id));
    if (result === 'copied') {
      setTips((x) => ({ ...x, [r.id]: 'copied' }));
      props.onAnnounce(t('online.saved.copied'));
      timers.current.set(
        r.id,
        setTimeout(() => {
          if (!live.current) return;
          setTips(({ [r.id]: _gone, ...rest }) => rest);
          props.onAnnounce('');
        }, 2000),
      );
    } else if (result === 'failed') {
      setTips((x) => ({ ...x, [r.id]: 'copy_failed' }));
      props.onAnnounce(t('online.common.copy_failed'));
    } else {
      copyGone = true; // the browser cannot copy: the link stands as text, and no row offers the button for the rest of the page load
      bump((n) => n + 1);
    }
  };
  const deleteAll = async (): Promise<void> => {
    setConfirmAll(false);
    pendingRef.current = null; // the deletion of all takes the one that waits with the rest
    setPending(null);
    try {
      await deleteAllSavedGames();
    } catch {
      // the games stay
    }
    const list = await readSavedGames().catch(() => null);
    if (live.current) {
      const over = (list ?? []).filter((r) => r.status === 'over');
      if (list !== null && over.length === 0) {
        focusAfter.current = { kind: 'empty' };
        props.onAnnounce(t('online.saved.delete_all.done'));
      }
      setRecords(over);
    }
    onWritten.current?.();
  };

  const list = records ?? [];
  const shown = list.filter((r) => r.id !== pending?.record.id);
  return (
    <main className="ml-ol-page" aria-busy={records === null}>
      <a className="ml-ol-back" href={hrefOf('lobby')}>
        <Ico name="back" />
        {t('online.lobby.title')}
      </a>
      <h1 className="ml-ol-page__title">{t('online.saved.title')}</h1>
      {props.notice}
      {props.strip}
      <div className="ml-ol-cols ml-ol-cols--narrow">
        <div className="ml-ol-col" ref={root}>
          {(props.swept ?? 0) > 0 && (
            <div className="ml-ol-msg">
              <Ico name="info" />
              <div className="ml-ol-msg__body">{tn('online.saved.swept', props.swept ?? 0)}</div>
            </div>
          )}
          {records !== null && list.length === 0 ? (
            <section className="ml-ol-section">
              <h2 className="ml-ol-section__title" tabIndex={-1} data-empty-heading="">
                {t('online.saved.empty.heading')}
              </h2>
              <p>{t('online.saved.empty.text')}</p>
            </section>
          ) : (
            <>
              <p className="ml-ol-muted ml-ol-retention">
                <Ico name="info" />
                <span>{t('online.saved.retention')}</span>
              </p>
              <ul className="ml-ol-games">
                {list.map((r) => {
                  const name = nameOf(r);
                  if (r.id === pending?.record.id) {
                    return (
                      <li key={r.id} className="ml-ol-game" data-deleted="">
                        <div className="ml-ol-msg ml-ol-msg--good">
                          <Ico name="check" />
                          <div className="ml-ol-msg__body">
                            <p>{t('online.saved.deleted.text', { name })}</p>
                            <div>
                              <button type="button" className="ml-btn" data-undo="" onClick={onUndo}>
                                <span>{t('online.saved.undo')}</span>
                              </button>
                            </div>
                          </div>
                        </div>
                      </li>
                    );
                  }
                  const { when, about } = dayText(r);
                  const tail = (
                    <span className="ml-visually-hidden">
                      {' '}
                      {t('online.saved.about.game', { name, when: about })}
                    </span>
                  );
                  const plies = pliesOf(r);
                  const tip = tips[r.id];
                  return (
                    <li key={r.id} className="ml-ol-game">
                      <div className="ml-ol-game__main">
                        <h3 className="ml-ol-game__name">
                          {name}
                          {contactGone(r) && <span className="ml-ol-muted"> {t('online.saved.row.contact_deleted')}</span>}
                        </h3>
                        <p className="ml-ol-game__res">{resultText(r)}</p>
                        <span className={`ml-ol-kind ml-ol-kind--${r.kind} ml-ol-kind--sm`}>
                          <Ico name={r.kind === 'new' ? 'new' : 'branch'} />
                          {r.kind === 'new' ? t('online.challenge.kind_new') : t('online.saved.row.continued', { k: r.startPly })}
                        </span>
                        <p className="ml-ol-muted">{tn('online.saved.row.ended', plies, { when })}</p>
                        <p className="ml-ol-muted">{t('online.saved.row.kept_until', { date: formatDate(keptUntil(r), language, props.timeZone) })}</p>
                      </div>
                      <div className="ml-ol-game__acts">
                        <button type="button" className="ml-btn" onClick={() => void onOpen(r)}>
                          <Ico name="play" />
                          <span>{t('online.saved.open')}</span>
                          {tail}
                        </button>
                        {!copyGone && (
                          <button type="button" className="ml-btn" onClick={() => void onCopy(r)}>
                            <Ico name={tip === 'copied' ? 'check' : 'link'} />
                            <span>{t('online.saved.copy_link')}</span>
                            {tail}
                          </button>
                        )}
                        <button type="button" className="ml-btn" data-delete={r.id} onClick={() => void onDelete(r)}>
                          <Ico name="trash" />
                          <span>{t('online.saved.delete')}</span>
                          {tail}
                        </button>
                      </div>
                      <p className="ml-ol-copy__tip ml-ol-game__tip">
                        {tip === 'copied' && <Ico name="check" />}
                        {tip === 'copied' ? t('online.saved.copied') : tip === 'copy_failed' ? t('online.common.copy_failed') : ''}
                        {copyGone && <span className="ml-ol-code__link" data-copy-link="">{linkOf(gameAddress(r))}</span>}
                      </p>
                    </li>
                  );
                })}
              </ul>
              {shown.length > 0 || pending ? (
                <div className="ml-ol-stack">
                  <button type="button" className="ml-btn" onClick={() => setConfirmAll(true)}>
                    <Ico name="trash" />
                    <span>{t('online.saved.delete_all.button')}</span>
                  </button>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>
      {confirmAll && (
        <ConfirmDialog
          title={t('online.saved.delete_all.title')}
          text={tn('online.saved.delete_all.text', shown.length)}
          confirm={t('online.saved.delete_all.confirm')}
          cancel={t('online.common.cancel')}
          onConfirm={() => void deleteAll()}
          onCancel={() => setConfirmAll(false)}
        />
      )}
    </main>
  );
}
