/**
 * The challenge screen of the player who sends a challenge (states 7.1 to 7.4, 7.25 and 7.29): the kind of game first, the rules, the choices of the host, W-IP or the line of the stored choice,
 * the two minutes, and "Send challenge" with the result of the call below it.
 *
 * Origin: UI spec, flow 7 and "Results of `challenge()`"; ADR 0007, rows S7 and S8, W-IP; the game spec, "Host, guest and what the host decides" (the host chooses the variant and the seat; seat 0
 * begins) and "Continuing a position" (the variant of a continued game is the source's; the host chooses the side, the side on move preselected); owner decisions R3 and R5.
 * Rationale: the dialog sends nothing itself: it hands the choice to its caller, which stores the IP choice and calls `challenge()`. While the call is pending the button keeps its slot and label
 * with `aria-disabled`, so that the focus and the layout stay and a second tap does nothing (criterion 81).
 * Limits: a continued game needs its start position checked by the engine before it goes out; the caller does that through `challenge()`, which answers `unsupported`.
 */
import { useEffect, useRef, useState } from 'react';
import { useT } from '../../ui/texts';
import type { TextKey } from '../../ui/texts';
import type { OnlineVariant } from '../game/types.ts';
import { useOnlineT } from '../i18n/index';
import { BoardPreview, GameFacts, IpBlock, KindMarker } from './challenge-parts';
import type { IpMode } from './challenge-parts';
import { Ico } from './icons';
import { OnlineDialog } from './OnlineDialog';

export type { IpMode } from './challenge-parts';
export type ChallengeError = 'busy' | 'unsupported' | 'hidden' | 'not-connected';
export interface ChallengeChoice {
  /** The box of W-IP; meaningful only while `ipMode` is `first`. */
  hide: boolean;
  variant: OnlineVariant;
  /** The seat of the sender: seat 0 begins. */
  hostSeat: 0 | 1;
}
export interface ChallengeDialogProps {
  name: string;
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

const ERROR_KEY = {
  busy: 'online.challenge.result.busy',
  unsupported: 'online.challenge.result.unsupported',
  hidden: 'online.challenge.result.hidden',
  'not-connected': 'online.challenge.result.not_connected',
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
            <button type="button" className="ml-btn ml-btn--primary" onClick={send} {...(props.pending ? { 'aria-disabled': 'true' } : {})}>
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
      {continued && <BoardPreview variant={variant} start={props.start} localSeat={hostSeat} />}
      <GameFacts variant={variant} {...(continued ? {} : { begins: beginsText })} />
      {!continued && (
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
      {continued && (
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
      <IpBlock mode={props.ipMode} name={props.name} hide={hide} onHide={setHide} onChange={props.onChangeIp} />
      <p className="ml-ol-muted">{t('online.challenge.answer_in', { name: props.name })}</p>
    </OnlineDialog>
  );
}
