/**
 * The lobby shell: the strip, the contacts with their presence, and the way to "Online privacy". It shows states of both tiers (UI spec, "Components that show states of both tiers"):
 * before any session it reads the names from the device and shows no presence; the network parts (challenge, adding contacts, invite) enter later as props of later slices.
 *
 * Origin: UI spec flows 1 and 4, states 1.2, 1.4, 1.5, 1.6, 4.3; design rule 2 of the gallery: presence is shown only while the tab is connected, and a second tab that is online through
 * another tab offers no "Challenge"; a line above its list says why.
 */
import { useOnlineT } from '../i18n/index';
import type { PresenceState } from '../transport/index.ts';
import { hrefOf } from '../../online-shell/routes';
import { Ico } from './icons';
import { PresenceTag } from './PresenceTag';
import type { PresenceKind } from './PresenceTag';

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
  /** `offline`: this tab is not activated; `not-connected`: activated but not connected; `live`: the presence of `presence` counts. */
  presenceMode: 'offline' | 'not-connected' | 'live';
  presence: Record<string, PresenceState>;
  /** This tab is online through another tab: no "Challenge", and a line says why. */
  follower: boolean;
  /** A notice above the strip (an error of the device data). */
  notice?: React.ReactNode;
}

export function Lobby(props: LobbyProps): React.JSX.Element {
  const { t } = useOnlineT();
  const kindOf = (c: LobbyContact): PresenceKind => {
    if (c.hidePresence) return 'hidden';
    if (props.presenceMode === 'offline') return 'unknown';
    if (props.presenceMode === 'not-connected') return 'unknown_not_connected';
    return props.presence[c.id] ?? 'offline';
  };
  const contacts = props.contacts ?? [];
  return (
    <main className="ml-ol-page">
      <h1 className="ml-ol-page__title">{t('online.lobby.title')}</h1>
      {props.notice}
      {props.strip}
      <div className="ml-ol-cols">
        <div className="ml-ol-col">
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
                  const kind = kindOf(c);
                  return (
                    <li key={c.id} className="ml-ol-item" {...(kind === 'offline' || kind === 'hidden' || kind.startsWith('unknown') ? { 'data-quiet': '' } : {})}>
                      <div className="ml-ol-item__main">
                        <span className="ml-ol-item__name">{c.name}</span>
                        <PresenceTag kind={kind} />
                      </div>
                      <div className="ml-ol-item__acts" />
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          <p className="ml-ol-muted">{t('online.lobby.no_directory')}</p>
        </div>
        <div className="ml-ol-col">
          <div className="ml-ol-rows">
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
