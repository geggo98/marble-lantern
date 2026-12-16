/**
 * The code comparison: each device shows its own six digits and asks for the other device's (UI spec flow 6, states 6.1, 6.2, 6.4 to 6.10 and 6.14).
 *
 * Origin: ADR 0006, "What the SAS screen says" (texts C1 to C9 and the rules "Controls and markup"); the spec's table "Results of `enterCode()`" (the text comes from `PairingView.text`; `format` and
 * `not-yet` have no text in the view and show the note of the result); criteria 23 and 83; the gallery (`sas_screen()`).
 * Rationale: the screen never shows the expected code and has no control that copies or sends the own code; it is not selectable text, so the easy way to "compare" is not to copy it. The reading
 * order puts the channel line (C2) and the address check (C3 or C4) above the field, so that neither the keyboard nor a screen reader skips them.
 * Criterion 67: `role="alert"` stands only on the form errors 6.6 (format) and 6.7, 6.8 (C7); the own code (6.5, C6) and the note `not-yet` stand in the page and the announcer speaks them.
 * Limits: `format-detection` is set by this screen while it is shown (ADR 0006 asks the page to set it; the join page also carries it statically). C4 shows only in a browser tab (the caller says
 * whether the app runs as an installed app); the address that the text names is the build's `<app origin>`, never `location.origin`, because a copy of the app at another origin would otherwise
 * name itself.
 */
import { useEffect, useId, useState } from 'react';
import { useOnlineT } from '../i18n/index';
import type { EntryOutcome } from '../contacts/pairing-runner.ts';
import type { Text } from '../contacts/pairing-machine.ts';
import { Field } from './Field';
import { Ico } from './icons';
import { possessive } from './names';
import { formatWhen } from './time';

export interface CodeCompareProps {
  view: { side: 'inviter' | 'invitee'; name: string; phase: string; code?: string; acceptsEntries: boolean; triesLeft?: 1 | 2 | 3; text?: Text; deadline: number };
  /** The compact `ConnectionStrip`. */
  strip: React.ReactNode;
  /** The app runs as an installed app (`display-mode: standalone`): there is no address bar to check. */
  standalone: boolean;
  now?: number;
  timeZone?: string;
  onEnter: (typed: string) => Promise<EntryOutcome>;
  onCancel: () => void;
  /** One sentence for the announcer of the page. */
  onAnnounce: (sentence: string) => void;
}

type Note = null | 'format' | 'not-yet';

export function CodeCompare(props: CodeCompareProps): React.JSX.Element {
  const { t, tn, language } = useOnlineT();
  const { view } = props;
  const [typed, setTyped] = useState('');
  const [note, setNote] = useState<Note>(null);
  const uid = useId();
  const [d1, d2] = [view.code?.slice(0, 3) ?? '', view.code?.slice(3) ?? ''];
  const name = view.name;
  const namePoss = possessive(name, language);

  // The page sets `format-detection` so that the browser does not turn the code into a phone link (ADR 0006).
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'format-detection';
    meta.content = 'telephone=no';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);

  const c9 = t('online.pair.c9', { name, namePoss });
  const matched = view.text === 'C9';
  useEffect(() => {
    if (matched) props.onAnnounce(c9);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per change of the text of the view
  }, [matched]);

  // the runner sets `acceptsEntries` only while the comparison runs and the code has not matched (UI spec, "Results of `enterCode()`": the field is disabled while it is false)
  const canEnter = view.acceptsEntries;
  const submit = (): void => {
    if (!canEnter) return;
    void props.onEnter(typed).then((r) => setNote(r === 'format' ? 'format' : r === 'not-yet' ? 'not-yet' : null));
  };

  // `alert`: a form error (6.6 to 6.8); `speak`: no alert, the announcer says it (6.5 and `not-yet`)
  let feedback: { text: string; bad: boolean; alert: boolean; speak: boolean } | null = null;
  if (note === 'format') feedback = { text: t('online.pair.format'), bad: true, alert: true, speak: false };
  else if (note === 'not-yet') feedback = { text: t('online.pair.not_yet'), bad: true, alert: false, speak: true };
  else if (view.text === 'C6') feedback = { text: t('online.pair.c6', { name, namePoss }), bad: true, alert: false, speak: true };
  else if (view.text === 'C7') feedback = { text: tn('online.pair.c7', view.triesLeft ?? 0, { name }), bad: true, alert: true, speak: false };
  else if (view.text === 'C9') feedback = { text: c9, bad: false, alert: false, speak: false };
  const spoken = feedback?.speak ? feedback.text : null;
  useEffect(() => {
    if (spoken !== null) props.onAnnounce(spoken);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per change of the sentence
  }, [spoken]);

  const c2Id = `${uid}c2`;
  const triesId = `${uid}t`;
  const feedbackId = `${uid}f`;
  const dots = [0, 1, 2].map((i) => <i key={i} {...(i < (view.triesLeft ?? 0) ? { 'data-left': '' } : {})} />);
  const origin =
    view.side === 'inviter' ? (
      <div className="ml-ol-msg" role="note">
        <Ico name="shield" />
        <div className="ml-ol-msg__body">{t('online.pair.c3', { name })}</div>
      </div>
    ) : props.standalone ? null : (
      <div className="ml-ol-msg" role="note">
        <Ico name="shield" />
        <div className="ml-ol-msg__body">{t('online.pair.c4')}</div>
      </div>
    );
  return (
    <main className="ml-ol-page">
      <h1 className="ml-ol-page__title">{t('online.pair.title', { name })}</h1>
      {props.strip}
      <div className="ml-ol-cols">
        <div className="ml-ol-col ml-ol-sas">
          <p className="ml-ol-who">{t('online.pair.c1', { name })}</p>
          <div className="ml-ol-code">
            <p className="ml-ol-code__label">{t('online.pair.c1_own', { name })}</p>
            <p className="ml-ol-code__digits">
              <span aria-hidden="true">{d1}</span> <span aria-hidden="true">{d2}</span>
              <span className="ml-visually-hidden">{[...(view.code ?? '')].join(' ')}</span>
            </p>
          </div>
          <div className="ml-ol-msg" role="note" id={c2Id}>
            <Ico name="phone" />
            <div className="ml-ol-msg__body">{t('online.pair.c2')}</div>
          </div>
          {origin}
          <Field
            label={t('online.pair.field.label', { namePoss })}
            value={typed}
            onChange={(v) => {
              setTyped(v);
              setNote(null);
            }}
            inputMode="numeric"
            autoComplete="off"
            disabled={!canEnter}
            invalid={note === 'format'}
            describedBy={[c2Id, view.triesLeft !== undefined ? triesId : '', feedback ? feedbackId : ''].filter(Boolean).join(' ')}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit();
            }}
            className="ml-ol-entry"
            inline={
              <button type="button" className="ml-btn ml-btn--primary" {...(canEnter ? {} : { 'aria-disabled': 'true' as const })} onClick={submit}>
                <span>{t('online.pair.field.check')}</span>
              </button>
            }
            after={
              view.triesLeft !== undefined ? (
                <p className="ml-ol-field__hint">
                  <span className="ml-ol-tries" id={triesId}>
                    <span className="ml-ol-tries__dots" aria-hidden="true">
                      {dots}
                    </span>
                    {tn('online.pair.field.tries', view.triesLeft)}
                  </span>
                </p>
              ) : null
            }
          />
          {feedback && (
            <div className={`ml-ol-msg ${feedback.bad ? 'ml-ol-msg--bad' : 'ml-ol-msg--good'}`} id={feedbackId} {...(feedback.alert ? { role: 'alert' } : {})}>
              <Ico name={feedback.bad ? (view.text === 'C6' || note ? 'info' : 'alert') : 'check'} />
              <div className="ml-ol-msg__body">{feedback.text}</div>
            </div>
          )}
        </div>
        <div className="ml-ol-col">
          <details className="ml-ol-more ml-ol-more--plain">
            <summary>{t('online.pair.why.summary')}</summary>
            <div className="ml-ol-prose">
              <p>{t('online.pair.why.reason')}</p>
              <p>{t('online.pair.c5')}</p>
            </div>
          </details>
          <p className="ml-ol-muted">{t('online.pair.deadline', { when: formatWhen(view.deadline, props.now ?? Date.now(), language, props.timeZone) })}</p>
          <button type="button" className="ml-btn" onClick={props.onCancel}>
            <span>{t('online.pair.cancel')}</span>
          </button>
        </div>
      </div>
    </main>
  );
}
