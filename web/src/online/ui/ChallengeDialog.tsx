/**
 * The challenge screen of the player who sends a challenge (states 7.1 to 7.4, 7.25 and 7.29): the kind of game first, the rules, the choices of the host, W-IP or the line of the stored choice,
 * the two minutes, and "Send challenge" with the result of the call below it.
 *
 * Origin: UI spec, flow 7 and "Results of `challenge()`"; ADR 0007, rows S7 and S8, W-IP; the game spec, "Host, guest and what the host decides" (the host chooses the variant and the seat; seat 0
 * begins) and "Continuing a position" (the variant of a continued game is the source's; the host chooses the side, the side on move preselected); owner decisions R3 and R5.
 * Rationale: the dialog sends nothing itself: it hands the choice to its caller, which stores the IP choice and calls `challenge()`. While the call is pending the button keeps its slot and label
 * with `aria-disabled`, so that the focus and the layout stay and a second tap does nothing (criterion 81).
 * Limits: a continued game needs its start position checked by the engine before it goes out; the caller does that through `challenge()`, which answers `unsupported`.
 * A game of three (slice 7; help spec, "Seats and what the host decides"): with another contact to choose, "Players" offers 2 or 3; then one list per seat takes You, a contact or the AI (at most one),
 * the contacts get one IP notice each (the sender's address goes to the guests that it chose), and seat 0 begins, so the choice "Who begins" and the side of a continued game of two do not apply.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { useT } from '../../ui/texts';
import type { TextKey } from '../../ui/texts';
import type { OnlineVariant, SeatChoice } from '../game/types.ts';
import { useOnlineT } from '../i18n/index';
import { BoardPreview, GameFacts, IpBlock, KindMarker } from './challenge-parts';
import type { IpMode } from './challenge-parts';
import { Ico } from './icons';
import { OnlineDialog } from './OnlineDialog';

export type { IpMode } from './challenge-parts';
export type ChallengeError = 'busy' | 'unsupported' | 'hidden' | 'not-connected' | 'not-contacts';
export interface ChallengeChoice {
  /** The box of W-IP; meaningful only while `ipMode` is `first`. */
  hide: boolean;
  variant: OnlineVariant;
  /** The seat of the sender: seat 0 begins. */
  hostSeat: 0 | 1 | 2;
  /** A game of three: the seats in seat order, and the box of W-IP of each contact among them (meaningful only for a contact whose `ipMode` is `first`). */
  three?: { seats: SeatChoice[]; hide: Readonly<Record<string, boolean>> };
}
/** A contact besides the one that the player tapped, who can sit on a seat of a game of three. */
export interface OtherContact {
  id: string;
  name: string;
  ipMode: IpMode;
}
/** Three seats with one "You", the tapped contact once and no contact twice; the third seat is then another contact or the AI, so at most one AI follows. */
const seatsValid = (seats: readonly string[], tapped: string): boolean => {
  const contacts = seats.filter((v) => v.startsWith('c:'));
  return seats.filter((v) => v === 'me').length === 1 && contacts.includes(tapped) && new Set(contacts).size === contacts.length;
};

export interface ChallengeDialogProps {
  name: string;
  /** The contact that the player tapped (needed for a game of three). */
  contactId?: string;
  /** The number of players of the position that a continued game starts from (default 2): a continued game keeps it, so the dialog offers no choice. */
  startPlayers?: 2 | 3;
  /** The seats of a restart (a desynced game or a take-back): the lists start on them, when they fit this dialog (three seats, the tapped contact among them, only contacts that this player has). */
  initialSeats?: readonly SeatChoice[];
  /** The other contacts; with at least one, the dialog offers a game of three. */
  others?: readonly OtherContact[];
  /** "Change" of the IP notice of another contact. */
  onChangeIpFor?: (contactId: string) => void;
  /** The compact connection strip: the dialog needs the connection too. */
  strip: React.ReactNode;
  /** The moves of the start position: empty for a new game. */
  start: readonly number[];
  initialVariant: OnlineVariant;
  ipMode: IpMode;
  /** From the tap on "Send challenge" until the call resolves or the game shows `challenging` (state 7.29). */
  pending: boolean;
  error: ChallengeError | null;
  onSend: (choice: ChallengeChoice) => void;
  onCancel: () => void;
  onChangeIp: () => void;
  onAnnounce?: (sentence: string) => void;
}

export const ERROR_KEY = {
  busy: 'online.challenge.result.busy',
  unsupported: 'online.challenge.result.unsupported',
  hidden: 'online.challenge.result.hidden',
  'not-connected': 'online.challenge.result.not_connected',
  'not-contacts': 'online.three.not_contacts',
} as const;

function Choice<T extends string>(props: { legend: string; name: string; value: T; options: { value: T; label: string; note?: string }[]; onChange: (v: T) => void; autofocus?: boolean }): React.JSX.Element {
  return (
    <fieldset className="ml-ol-fieldset">
      <legend className="ml-ol-field__label">{props.legend}</legend>
      {props.options.map((o) => (
        <label key={o.value} className="ml-ol-radio">
          <input type="radio" name={props.name} checked={props.value === o.value} onChange={() => props.onChange(o.value)} {...(props.autofocus && props.value === o.value ? { 'data-autofocus': '' } : {})} />
          <span>
            <b>{o.label}</b>
            {o.note !== undefined && <> <span className="ml-ol-muted">{o.note}</span></>}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export function ChallengeDialog(props: ChallengeDialogProps): React.JSX.Element {
  const { t } = useOnlineT();
  const { t: tx } = useT();
  const continued = props.start.length > 0;
  const [variant, setVariant] = useState(props.initialVariant);
  const [changing, setChanging] = useState(false);
  const [begins, setBegins] = useState<'me' | 'contact'>('me');
  const [side, setSide] = useState<'mover' | 'other'>('mover');
  const [hide, setHide] = useState(false);
  // a game of three: the list of each seat holds 'me', 'c:<contact id>' or 'ai'
  const others = props.others ?? [];
  const canThree = others.length > 0 && props.contactId !== undefined;
  const [count, setCount] = useState<2 | 3>(2);
  const tapped = `c:${props.contactId ?? ''}`;
  const seeded = (() => {
    const given = props.initialSeats;
    if (!given || given.length !== 3) return null;
    const values = given.map((x) => (x.kind === 'me' ? 'me' : x.kind === 'ai' ? 'ai' : `c:${x.contactId}`));
    const known = new Set(['me', 'ai', tapped, ...others.map((o) => `c:${o.id}`)]);
    return values.every((v) => known.has(v)) && seatsValid(values, tapped) ? { values, strength: given.find((x) => x.kind === 'ai')?.strength ?? 2 } : null;
  })();
  const [seats, setSeats] = useState<string[]>(() => seeded?.values ?? ['me', tapped, others[0] ? `c:${others[0].id}` : 'ai']);
  const [strength, setStrength] = useState(seeded?.strength ?? 2);
  const [coHides, setCoHides] = useState<Record<string, boolean>>({});
  const strengthId = useId();
  const seatIds = [useId(), useId(), useId()];
  const isThree = continued ? (props.startPlayers ?? 2) === 3 : canThree && count === 3; // a continued game keeps the players of its position
  const contactSeats = seats.filter((v) => v.startsWith('c:'));
  const seatsOk = seatsValid(seats, tapped);
  const hostSeat3 = Math.max(0, seats.indexOf('me')) as 0 | 1 | 2;
  const all = [{ id: props.contactId ?? '', name: props.name, ipMode: props.ipMode }, ...others];
  const chosen = all.filter((c) => contactSeats.includes(`c:${c.id}`));
  // seat 0 moves at an even ply (game spec): the side on move of a start position of k plies is seat k mod 2
  const hostSeat: 0 | 1 = continued ? ((props.start.length % 2) ^ (side === 'mover' ? 0 : 1)) as 0 | 1 : begins === 'me' ? 0 : 1;

  // the announcer gets the pending line once, when the call begins
  const announced = useRef(false);
  useEffect(() => {
    if (!props.pending) {
      announced.current = false;
      return;
    }
    if (announced.current) return;
    announced.current = true;
    props.onAnnounce?.(t('online.challenge.pending_announce', { name: props.name }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per pending phase
  }, [props.pending]);

  const send = (): void => {
    if (props.pending) return;
    if (isThree) {
      if (!seatsOk) return;
      const choices = seats.map((v): SeatChoice => (v === 'me' ? { kind: 'me' } : v === 'ai' ? { kind: 'ai', strength } : { kind: 'contact', contactId: v.slice(2) }));
      props.onSend({ hide, variant, hostSeat: hostSeat3, three: { seats: choices, hide: { [props.contactId ?? '']: hide, ...coHides } } });
      return;
    }
    props.onSend({ hide, variant, hostSeat });
  };
  const beginsText = begins === 'me' ? t('online.challenge.begins_me') : t('online.challenge.begins_contact', { name: props.name });
  const radio = <K extends TextKey>(key: K): string => tx(key);

  return (
    <OnlineDialog
      title={t('online.challenge.title', { name: props.name })}
      onEscape={props.onCancel}
      foot={
        <div className="ml-ol-foot">
          <div className="ml-ol-stack">
            <button type="button" className="ml-btn ml-btn--primary" onClick={send} {...(props.pending || (isThree && !seatsOk) ? { 'aria-disabled': 'true' } : {})}>
              <Ico name="play" />
              <span>{t('online.challenge.send')}</span>
            </button>
            <button type="button" className="ml-btn" onClick={props.onCancel}>
              <span>{t('online.common.cancel')}</span>
            </button>
          </div>
          {props.pending && <p className="ml-ol-muted">{t('online.challenge.pending', { name: props.name })}</p>}
          {props.error && (
            <p className="ml-ol-msg ml-ol-msg--bad" role="alert">
              <Ico name="alert" />
              <span className="ml-ol-msg__body">{t(ERROR_KEY[props.error], { name: props.name })}</span>
            </p>
          )}
        </div>
      }
    >
      {props.strip}
      <KindMarker kind={continued ? 'continued' : 'new'} ply={props.start.length} />
      {canThree && !continued && (
        <fieldset className="ml-ol-fieldset">
          <legend className="ml-ol-field__label">{t('online.three.players.legend')}</legend>
          {([2, 3] as const).map((n) => (
            <label key={n} className="ml-ol-radio">
              <input type="radio" name="players" value={String(n)} checked={count === n} onChange={() => setCount(n)} />
              <span>
                <b>{n}</b>
              </span>
            </label>
          ))}
        </fieldset>
      )}
      {continued && <BoardPreview variant={variant} start={props.start} localSeat={isThree ? (seatsOk ? hostSeat3 : 0) : hostSeat} {...(isThree ? { players: 3 as const } : {})} />}
      <GameFacts variant={variant} {...(continued || isThree ? {} : { begins: beginsText })} />
      {isThree && (
        <div className="ml-ol-pick">
          {seats.map((v, i) => (
            <div key={i} className="ml-ol-field">
              <label className="ml-ol-field__label" htmlFor={seatIds[i]}>
                {t('online.three.seat.legend', { n: i + 1 })}
              </label>
              <select id={seatIds[i]} data-seat={i} value={v} onChange={(e) => setSeats(seats.map((x, k) => (k === i ? e.currentTarget.value : x)))}>
                <option value="me">{t('online.three.seat.me')}</option>
                {all.map((c) => (
                  <option key={c.id} value={`c:${c.id}`}>
                    {c.name}
                  </option>
                ))}
                <option value="ai">{t('online.three.seat.ai')}</option>
              </select>
            </div>
          ))}
          {seats.includes('ai') && (
            <div className="ml-ol-field">
              <label className="ml-ol-field__label" htmlFor={strengthId}>
                {t('online.three.ai_strength')}
              </label>
              <select id={strengthId} data-strength="" value={String(strength)} onChange={(e) => setStrength(Number(e.currentTarget.value))}>
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={String(n - 1)}>
                    {tx(`level_${n}` as 'level_1')}
                  </option>
                ))}
              </select>
            </div>
          )}
          {chosen.length === 2 && <p className="ml-ol-small">{t('online.three.must_be_contacts', { name: chosen[0]!.name, co: chosen[1]!.name })}</p>}
          {!seatsOk && <p className="ml-ol-msg ml-ol-msg--bad">{t('online.three.seats_incomplete')}</p>}
        </div>
      )}
      {!continued && !isThree && (
        <button type="button" className="ml-ol-back" onClick={() => setChanging((c) => !c)} aria-expanded={changing} data-autofocus="">
          <Ico name="edit" />
          {t('online.challenge.change_game')}
        </button>
      )}
      {!continued && changing && (
        <div className="ml-ol-pick">
          <Choice legend={radio('start_rows_legend')} name="rows" value={String(variant.rows)} options={[{ value: '4', label: radio('start_rows_4') }, { value: '5', label: radio('start_rows_5') }]} onChange={(v) => setVariant({ ...variant, rows: v === '4' ? 4 : 5 })} />
          <Choice legend={radio('start_jump_legend')} name="jump" value={variant.jump} options={[{ value: 'adjacent', label: radio('start_jump_adjacent') }, { value: 'long', label: radio('start_jump_long') }]} onChange={(v) => setVariant({ ...variant, jump: v })} />
          <Choice
            legend={radio('start_camps_legend')}
            name="camps"
            value={variant.camps}
            options={[{ value: 'closed', label: radio('start_camps_closed') }, { value: 'pass-through', label: radio('start_camps_pass') }, { value: 'open', label: radio('start_camps_open') }]}
            onChange={(v) => setVariant({ ...variant, camps: v })}
          />
          <Choice
            legend={t('online.challenge.game_rows.begins')}
            name="begins"
            value={begins}
            options={[{ value: 'me', label: t('online.challenge.begins_me') }, { value: 'contact', label: t('online.challenge.begins_contact', { name: props.name }) }]}
            onChange={setBegins}
          />
        </div>
      )}
      {continued && !isThree && (
        <Choice
          legend={t('online.challenge.side.legend')}
          name="side"
          autofocus
          value={side}
          options={[
            { value: 'mover', label: t('online.challenge.side.mover'), note: t('online.challenge.side.you_next') },
            { value: 'other', label: t('online.challenge.side.opposite'), note: t('online.challenge.side.they_next', { name: props.name }) },
          ]}
          onChange={setSide}
        />
      )}
      {isThree ? (
        chosen.map((c, i) => (
          <IpBlock
            key={c.id}
            mode={c.ipMode}
            name={c.name}
            hide={i === 0 && c.id === props.contactId ? hide : (coHides[c.id] ?? false)}
            onHide={(h) => (c.id === props.contactId ? setHide(h) : setCoHides({ ...coHides, [c.id]: h }))}
            onChange={() => (c.id === props.contactId ? props.onChangeIp() : props.onChangeIpFor?.(c.id))}
          />
        ))
      ) : (
        <IpBlock mode={props.ipMode} name={props.name} hide={hide} onHide={setHide} onChange={props.onChangeIp} />
      )}
      <p className="ml-ol-muted">{t('online.challenge.answer_in', { name: props.name })}</p>
    </OnlineDialog>
  );
}
