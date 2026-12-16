/**
 * The views of the join page and of the paste flow inside the app: the first visit, the page after consent, "Opening the invite", and the two ends "invalid" and "used" (UI spec states 5.7 to 5.11).
 *
 * Origin: the contacts spec, "Join page" (the page starts offline like every page; "Continue" opens layer 1 and its tap also goes online); ADR 0006 C4 (the address check, only in a browser tab) and
 * "Errors" ("invalid or expired invite", "invite already used"; no message claims that someone else answered); owner decision D8; the gallery (`join_page()`).
 * Rationale: one picture for both entries (the join page and the paste field of the installed app); the container decides the stage and what a tap does.
 * Limits: the name field keeps its own text, starting from `name`, and reports each change, so that the container has it when the strip's "Go online" is the next tap (state 5.8).
 */
import { useState } from 'react';
import { hrefOf } from '../../online-shell/routes';
import { useOnlineT } from '../i18n/index';
import { Field } from './Field';
import { Ico } from './icons';

export type JoinStage = 'name' | 'consented' | 'opening' | 'invalid' | 'used';

export interface JoinPageViewProps {
  stage: JoinStage;
  /** The text the name field starts with. */
  name: string;
  onName: (name: string) => void;
  /** Called with the trimmed, non-empty name. */
  onContinue: (name: string) => void;
  /** The `ConnectionStrip` (full form), where the stage has one. */
  strip: React.ReactNode;
  /** ADR 0006 C4: the page names the address that it must come from; only in a browser tab. */
  originCheck: boolean;
  onOpenGame: () => void;
  /** The paste flow inside the app has a way back to the lobby; the join page has none. */
  onBack?: () => void;
}

export function JoinPageView(props: JoinPageViewProps): React.JSX.Element {
  const { t } = useOnlineT();
  const [name, setName] = useState(props.name);
  const trimmed = name.trim();
  const change = (v: string): void => {
    setName(v);
    props.onName(v);
  };
  const frame = (body: React.ReactNode): React.JSX.Element => (
    <main className="ml-ol-page">
      {props.onBack && (
        <a
          className="ml-ol-back"
          href={hrefOf('lobby')}
          onClick={(e) => {
            e.preventDefault();
            props.onBack?.();
          }}
        >
          <Ico name="back" />
          {t('online.lobby.title')}
        </a>
      )}
      <div className="ml-ol-cols ml-ol-cols--narrow">
        <div className="ml-ol-col">{body}</div>
      </div>
    </main>
  );
  if (props.stage === 'invalid' || props.stage === 'used') {
    const used = props.stage === 'used';
    return frame(
      <>
        <h1 className="ml-ol-page__title">{t(used ? 'online.join.used_title' : 'online.join.invalid_title')}</h1>
        <div className="ml-ol-msg ml-ol-msg--bad" role="alert">
          <Ico name="alert" />
          <div className="ml-ol-msg__body">{t(used ? 'online.join.used' : 'online.join.invalid')}</div>
        </div>
        <div className="ml-ol-stack">
          <button type="button" className="ml-btn ml-btn--primary" onClick={props.onOpenGame}>
            <span>{t('online.join.open_game')}</span>
          </button>
        </div>
      </>,
    );
  }
  if (props.stage === 'opening') {
    return frame(
      <>
        <h1 className="ml-ol-page__title">{t('online.join.title')}</h1>
        {props.strip}
        <div className="ml-ol-msg">
          <Ico name="wait" />
          <div className="ml-ol-msg__body">
            <span className="ml-ol-who">
              <span className="ml-spinner" aria-hidden="true" />
              {t('online.join.opening')}
            </span>
          </div>
        </div>
      </>,
    );
  }
  const first = props.stage === 'name';
  return frame(
    <>
      <h1 className="ml-ol-page__title">{t('online.join.title')}</h1>
      <p>{t('online.join.lead')}</p>
      {props.originCheck && (
        <div className="ml-ol-msg" role="note">
          <Ico name="shield" />
          <div className="ml-ol-msg__body">{t('online.join.origin')}</div>
        </div>
      )}
      <Field
        label={t('online.join.name.label')}
        hint={t('online.join.name.hint')}
        value={name}
        onChange={change}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && first && trimmed !== '') props.onContinue(trimmed);
        }}
      />
      {first ? (
        <>
          <div className="ml-ol-stack">
            <button
              type="button"
              className="ml-btn ml-btn--primary"
              {...(trimmed === '' ? { 'aria-disabled': 'true' as const } : {})}
              onClick={() => trimmed !== '' && props.onContinue(trimmed)}
            >
              <span>{t('online.join.continue')}</span>
            </button>
          </div>
          <p className="ml-ol-muted">{t('online.join.next')}</p>
        </>
      ) : (
        <>
          {props.strip}
          <p className="ml-ol-muted">{t('online.join.consented')}</p>
        </>
      )}
    </>,
  );
}
