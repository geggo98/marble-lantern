/**
 * "Online privacy": the page of the global controls of the online mode (UI spec flow 9 and states 2.10, 2.11; ADR 0007, "Controls").
 *
 * Origin: ADR 0007, "Controls", paragraph after the table: while the online mode is off the page shows only the warning W-GLOBAL, the switch, the links to layers 2 and 3 and, if online data
 * are stored on the device, "Delete all online data"; the other controls appear only while the online mode is on, so no control can store an online setting before consent (R17).
 * The gallery (`flows_a.py`, `privacy_settings`) for the layout and for the texts that no ADR draft holds.
 * Limits: the links to the contact pages of state 9.2 belong to slice 2 and are not drawn here. The relay mode comes from the caller (gap G7: the service does not tell it yet; the default is `ws`).
 */
import { useId } from 'react';
import { i18n } from '../../i18n/i18n';
import { FooterPrivacyLink } from '../../online-shell/FooterPrivacyLink';
import { hrefOf } from '../../online-shell/routes';
import { useOnlineT } from '../i18n/index';
import type { OnlineKey } from '../i18n/index';
import { fillConstants } from './fill';
import { Ico } from './icons';
import { Layer2 } from './ConsentSheet';
import { SwitchRow } from './SwitchRow';

export interface PrivacyPageProps {
  /** `nothing`: no database; `off`: the mode is off and data are kept; `on`; `paused`: on, but the consent text changed (ADR 0007, row S4). */
  mode: 'nothing' | 'off' | 'on' | 'paused';
  settings: { hideIp: boolean; lobbyOnly: boolean } | null;
  /** The `ConnectionStrip` of this page, built by the caller (only while the mode is on). */
  strip: React.ReactNode;
  iosRisk: boolean;
  relayMode: 'ws' | 'turn';
  /** "All online data on this device are deleted." */
  deleted: boolean;
  /** "Reset online identity" needs an activated tab (gap G10). */
  canReset: boolean;
  notice?: React.ReactNode;
  /** The finished games that the device keeps: while the mode is off, the row "Finished games" leads to the list (UI spec, "Saved games without the online mode", rule 3). */
  finished?: number;
  /** The contacts, linked while the mode is on (ADR 0007, "Controls": the links to the contact pages appear only then). */
  contacts?: { id: string; name: string }[];
  onOpenContact?: (id: string) => void;
  onSwitch: (on: boolean) => void;
  onSetting: (patch: { hideIp?: boolean; lobbyOnly?: boolean }) => void;
  onReview: () => void;
  onDeleteAll: () => void;
  onReset: () => void;
}

export function OnlinePrivacyPage(props: PrivacyPageProps): React.JSX.Element {
  const { t, tn, language } = useOnlineT();
  const resetHint = useId();
  const on = props.mode === 'on' || props.mode === 'paused';
  const stateWord = props.mode === 'paused' ? t('online.privacy.state_paused') : on ? t('online.privacy.state_on') : t('online.privacy.state_off');
  const switchText = props.mode === 'paused' ? t('online.privacy.switch_paused_text') : on ? t('online.off_sheet.switch_on') : t('online.privacy.switch_off_text');
  const costs = (name: 'ws' | 'turn', parts: string[]): React.JSX.Element => (
    <details className="ml-ol-more ml-ol-more--plain">
      <summary>{t('online.privacy.costs.summary')}</summary>
      <div className="ml-ol-prose">
        <ul className="ml-ol-bullets">
          {parts.map((p) => (
            <li key={p}>{t(`online.privacy.costs.${name}.${p}` as OnlineKey)}</li>
          ))}
        </ul>
      </div>
    </details>
  );
  return (
    <main className="ml-ol-page">
      <a className="ml-ol-back" href="#/play">
        <Ico name="back" />
        {t('online.privacy.back')}
      </a>
      <h1 className="ml-ol-page__title">{t('online.privacy.title')}</h1>
      {props.deleted && (
        <div className="ml-ol-msg ml-ol-msg--good">
          <Ico name="check" />
          <div className="ml-ol-msg__body">{t('online.privacy.deleted')}</div>
        </div>
      )}
      {props.notice}
      <div className="ml-ol-cols">
        <div className="ml-ol-col">
          <div className="ml-netwarn__item" role="note">
            <Ico name="alert" />
            <div className="ml-ol-msg__body">
              <h3 className="ml-ol-ip__title">{t('online.consent.global.title')}</h3>
              <p>{t('online.consent.global.text')}</p>
            </div>
          </div>
          <div className="ml-ol-rows">
            <SwitchRow label={t('online.off_sheet.switch_label')} desc={switchText} checked={on} state={stateWord} onChange={props.onSwitch} paused={props.mode === 'paused'} />
          </div>
          {props.mode === 'paused' && (
            <div className="ml-ol-stack">
              <button type="button" className="ml-btn ml-btn--primary" onClick={props.onReview}>
                <span>{t('online.privacy.paused.review')}</span>
              </button>
            </div>
          )}
          {props.mode === 'on' && props.settings && (
            <>
              {props.strip}
              <section className="ml-ol-section">
                <h2 className="ml-ol-section__title">{t('online.privacy.who_sees')}</h2>
                <div className="ml-ol-rows">
                  <SwitchRow
                    label={t('online.consent.details.choices.hide_ip')}
                    desc={t('online.privacy.hide_ip_text')}
                    checked={props.settings.hideIp}
                    state={props.settings.hideIp ? t('online.privacy.state_on') : t('online.privacy.state_off')}
                    onChange={(v) => props.onSetting({ hideIp: v })}
                    extra={
                      <div className="ml-ol-row__desc">
                        {props.relayMode === 'ws' ? costs('ws', ['slower', 'server', 'limits']) : costs('turn', ['slower', 'server', 'limits', 'same_network'])}
                      </div>
                    }
                  />
                  <SwitchRow
                    label={t('online.consent.details.choices.lobby_only')}
                    desc={t('online.privacy.lobby_only_text')}
                    checked={props.settings.lobbyOnly}
                    state={props.settings.lobbyOnly ? t('online.privacy.state_on') : t('online.privacy.state_off')}
                    onChange={(v) => props.onSetting({ lobbyOnly: v })}
                  />
                </div>
              </section>
            </>
          )}
        </div>
        <div className="ml-ol-col">
          {props.mode === 'on' && props.contacts && props.contacts.length > 0 && (
            <section className="ml-ol-section">
              <h2 className="ml-ol-section__title">{t('online.lobby.contacts_heading')}</h2>
              <div className="ml-ol-rows">
                {props.contacts.map((c) => (
                  <a
                    key={c.id}
                    className="ml-ol-row ml-ol-row--link"
                    href={hrefOf('lobby')}
                    onClick={(e) => {
                      e.preventDefault();
                      props.onOpenContact?.(c.id);
                    }}
                  >
                    <span className="ml-ol-row__label">{c.name}</span>
                    <Ico name="chevron" />
                  </a>
                ))}
              </div>
            </section>
          )}
          {props.iosRisk && (
            <section className="ml-ol-section">
              <h2 className="ml-ol-section__title">{t('online.privacy.storage_heading')}</h2>
              <div className="ml-ol-msg" role="note">
                <Ico name="phone" />
                <div className="ml-ol-msg__body">
                  <p>{t('online.ios.privacy_line')}</p>
                  <p>{i18n.t('pwa.install.ios')}</p>
                </div>
              </div>
            </section>
          )}
          {(props.mode === 'on' || props.mode === 'off') && (
            <section className="ml-ol-section">
              <h2 className="ml-ol-section__title">{t('online.privacy.data_heading')}</h2>
              {props.mode === 'off' && <p className="ml-ol-muted">{t('online.privacy.kept_note')}</p>}
              {props.mode === 'off' && (props.finished ?? 0) > 0 && (
                <div className="ml-ol-rows">
                  <a className="ml-ol-row ml-ol-row--link" href={hrefOf('games')}>
                    <span className="ml-ol-row__label">{tn('online.saved.privacy_row', props.finished ?? 0)}</span>
                    <Ico name="chevron" />
                  </a>
                </div>
              )}
              <div className="ml-ol-stack">
                {props.mode === 'on' && (
                  <button type="button" className="ml-btn" aria-disabled={props.canReset ? undefined : 'true'} aria-describedby={props.canReset ? undefined : resetHint} onClick={() => props.canReset && props.onReset()}>
                    <Ico name="key" />
                    <span>{t('online.consent.details.choices.reset')}</span>
                  </button>
                )}
                <button type="button" className="ml-btn" onClick={props.onDeleteAll}>
                  <Ico name="trash" />
                  <span>{t('online.consent.details.choices.delete_all')}</span>
                </button>
              </div>
              {props.mode === 'on' && !props.canReset && (
                <p className="ml-ol-muted" id={resetHint}>
                  {t('online.privacy.reset.offline_hint')}
                </p>
              )}
              {props.mode === 'on' && <p className="ml-ol-muted">{t('online.privacy.data_note')}</p>}
            </section>
          )}
          <Layer2 />
          <div className="ml-ol-links">
            <FooterPrivacyLink />
          </div>
          <p className="ml-ol-fine">{fillConstants(t('online.privacy.text_version'), language)}</p>
        </div>
      </div>
    </main>
  );
}
