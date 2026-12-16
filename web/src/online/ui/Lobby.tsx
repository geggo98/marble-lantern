/**
 * The lobby shell: the strip, the contacts with their presence, and the way to "Online privacy". It shows states of both tiers (UI spec, "Components that show states of both tiers"):
 * before any session it reads the names from the device and shows no presence; the network parts (challenge, adding contacts, invite) enter later as props of later slices.
 *
 * Origin: UI spec flows 1 and 4, states 1.2, 1.4, 1.5, 1.6, 4.1 to 4.3 and 4.9; design rule 2 of the gallery: presence is shown only while the tab is connected, and a second tab that is online
 * through another tab offers no "Challenge"; a line above its list says why.
 * The parts that need a session (the entry to the invite and the paste field, "Adding contacts") and the parts of later slices (`challengeAction`) enter as props and are missing without them
 * (UI spec, "Components that show states of both tiers").
 */
import { useOnlineT } from '../i18n/index';
import type { PresenceState } from '../gate.ts';
import { hrefOf } from '../../online-shell/routes';
import { Ico } from './icons';
import { PresenceTag } from './PresenceTag';
import { presenceKindOf } from './presence-kind';
import type { PresenceMode } from './presence-kind';
import { SwitchRow } from './SwitchRow';
import { formatWhen } from './time';

export interface LobbyContact {
  id: string;
  name: string;
  hidePresence: boolean;
}
export interface LobbyProps {
  /** The `ConnectionStrip`, already built by the caller. */
  strip: React.ReactNode;
  /** `null` while the names are not read yet. */
  contacts: LobbyContact[] | null;
  presenceMode: PresenceMode;
  presence: Record<string, PresenceState>;
  /** This tab is online through another tab: no "Challenge", and a line says why. */
  follower: boolean;
  /** A notice above the strip (an error of the device data). */
  notice?: React.ReactNode;
  /** A tap on a name opens the contact page. */
  onOpenContact?: (id: string) => void;
  /** The open invites and pairings of "Adding contacts"; `until` is the time that the line names. */
  adding?: AddingRow[] | null;
  onOpenPairing?: (id: string) => void;
  /** The entry to the invite and the paste field: only while a session exists. */
  invite?: { onInvite: () => void; onPaste: () => void } | null;
  /** The switch "Show me online only in the lobby" (state 4.2). */
  lobbyOnly?: { checked: boolean; onChange: (on: boolean) => void } | null;
  /** The button "Challenge" of a contact (slice 3): drawn only next to a contact that is online, while this tab is connected and is no follower. */
  challengeAction?: ((contactId: string) => React.ReactNode) | null;
  /** The banner of a continued challenge ("Continue from ply [k] with a contact", state 11.7), above the strip. */
  banner?: React.ReactNode;
  /** The cards of the games that stopped when the page closed or reloaded (state 8.19): the first thing of the contacts column. */
  suspended?: React.ReactNode;
  /** The row "Finished games" with the count of the games that the device holds (UI spec, "Saved games without the online mode", rule 3): shown in every state of the lobby, as long as there is one. */
  finished?: { count: number } | null;
  /** Above the side column: the iPhone hint of state 4.9. */
  sideTop?: React.ReactNode;
  /** The clock and the time zone of the "until" times (default: now, the device's zone). */
  now?: number;
  timeZone?: string;
}
export interface AddingRow {
  id: string;
  name: string;
  /** `invite`: an open invite ("Invite open until …"); `compare`: a pairing at the code comparison ("Compare codes before …"). */
  kind: 'invite' | 'compare';
  until: number;
}

export function Lobby(props: LobbyProps): React.JSX.Element {
  const { t, tn, language } = useOnlineT();
  const now = props.now ?? Date.now();
  const contacts = props.contacts ?? [];
  return (
    <main className="ml-ol-page">
      <h1 className="ml-ol-page__title">{t('online.lobby.title')}</h1>
      {props.notice}
      {props.banner}
      {props.strip}
      <div className="ml-ol-cols">
        <div className="ml-ol-col">
          {props.suspended}
          {contacts.length === 0 ? (
            <section className="ml-ol-section">
              <h2 className="ml-ol-section__title">{t('online.lobby.empty.heading')}</h2>
              <p>{t('online.lobby.empty.text')}</p>
            </section>
          ) : (
            <section className="ml-ol-section">
              <h2 className="ml-ol-section__title">{t('online.lobby.contacts_heading')}</h2>
              {props.follower && <p className="ml-ol-muted">{t('online.lobby.follower_lead')}</p>}
              <ul className="ml-ol-list">
                {contacts.map((c) => {
                  const kind = presenceKindOf(c, props.presenceMode, props.presence);
                  // `kind === 'online'` is only possible while the tab is connected (`presenceKindOf` answers "unknown" in every other mode)
                  const canChallenge = props.challengeAction && kind === 'online' && !props.follower;
                  return (
                    <li key={c.id} className="ml-ol-item" {...(kind === 'offline' || kind === 'hidden' || kind.startsWith('unknown') ? { 'data-quiet': '' } : {})}>
                      <div className="ml-ol-item__main">
                        <a
                          className="ml-ol-item__name"
                          href={hrefOf('lobby')}
                          onClick={(e) => {
                            e.preventDefault();
                            props.onOpenContact?.(c.id);
                          }}
                        >
                          {c.name}
                          <Ico name="chevron" />
                        </a>
                        <PresenceTag kind={kind} />
                      </div>
                      <div className="ml-ol-item__acts">{canChallenge ? props.challengeAction!(c.id) : null}</div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {props.adding && props.adding.length > 0 && (
            <section className="ml-ol-section">
              <h2 className="ml-ol-section__title">{t('online.lobby.adding_heading')}</h2>
              <ul className="ml-ol-list">
                {props.adding.map((p) => (
                  <li key={p.id} className="ml-ol-item">
                    <div className="ml-ol-item__main">
                      <a
                        className="ml-ol-item__name"
                        href={hrefOf('lobby')}
                        onClick={(e) => {
                          e.preventDefault();
                          props.onOpenPairing?.(p.id);
                        }}
                      >
                        {p.name}
                        <Ico name="chevron" />
                      </a>
                      <span className="ml-ol-muted">{t(p.kind === 'invite' ? 'online.lobby.invite_open_until' : 'online.lobby.compare_before', { when: formatWhen(p.until, now, language, props.timeZone) })}</span>
                    </div>
                    <div className="ml-ol-item__acts" />
                  </li>
                ))}
              </ul>
            </section>
          )}
          <p className="ml-ol-muted">{t('online.lobby.no_directory')}</p>
        </div>
        <div className="ml-ol-col">
          {props.sideTop}
          {props.invite && (
            <div className="ml-ol-stack">
              <button type="button" className="ml-btn ml-btn--primary" onClick={props.invite.onInvite}>
                <Ico name="userplus" />
                <span>{t('online.invite.title')}</span>
              </button>
              <button type="button" className="ml-btn" onClick={props.invite.onPaste}>
                <Ico name="paste" />
                <span>{t('online.invite.paste.title')}</span>
              </button>
            </div>
          )}
          <div className="ml-ol-rows">
            {props.finished && props.finished.count > 0 && (
              <a className="ml-ol-row ml-ol-row--link" href={hrefOf('games')}>
                <span className="ml-ol-row__label">{t('online.saved.lobby_row.title')}</span>
                <Ico name="chevron" />
                <span className="ml-ol-row__desc">{tn('online.saved.lobby_row.count', props.finished.count)}</span>
              </a>
            )}
            {props.lobbyOnly && (
              <SwitchRow
                label={t('online.consent.details.choices.lobby_only')}
                desc={t('online.lobby.lobby_only.text')}
                checked={props.lobbyOnly.checked}
                state={props.lobbyOnly.checked ? t('online.privacy.state_on') : t('online.privacy.state_off')}
                onChange={props.lobbyOnly.onChange}
              />
            )}
            <a className="ml-ol-row ml-ol-row--link" href={hrefOf('privacy')}>
              <span className="ml-ol-row__label">{t('online.lobby.privacy_row')}</span>
              <Ico name="chevron" />
              <span className="ml-ol-row__desc">{t('online.lobby.privacy_row_hint')}</span>
            </a>
          </div>
        </div>
      </div>
    </main>
  );
}
