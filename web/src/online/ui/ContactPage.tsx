/**
 * The page of one contact: name, presence, the two per-contact switches, rename and delete (UI spec, flow 4: states 4.4 to 4.7).
 *
 * Origin: ADR 0007, "Controls" (rows "Hide my IP address for this contact", "Hide my presence from this contact", "Delete contact", "Rename contact") and "Labels of the controls"; the paragraph after
 * the table: while "Hide your IP address in all games" is on, the per-contact switch shows as on and cannot be turned off, and the stored choice stays unchanged; the gallery (`contact_page()`).
 * Rationale: the page is a picture of the record and writes only through its callbacks, so the container decides what a write needs (the store of the session, or a store opened for the click).
 * Limits: "Challenge" belongs to slice 3 and enters as the prop `challenge`; a contact that is hidden never shows it. Which contact is open is memory only (no address names a contact).
 */
import { useEffect, useRef, useState } from 'react';
import { hrefOf } from '../../online-shell/routes';
import { useOnlineT } from '../i18n/index';
import { Field } from './Field';
import { Ico } from './icons';
import { PresenceTag } from './PresenceTag';
import type { PresenceKind } from './PresenceTag';
import { SwitchRow } from './SwitchRow';
import { formatDate } from './time';

export interface ContactPageProps {
  contact: { id: string; name: string; createdAt: number; hidePresence: boolean; ipChoice: 'direct' | 'hidden' | null };
  presenceKind: PresenceKind;
  /** "Hide your IP address in all games" is on: the per-contact switch shows on and cannot change. */
  globalHideIp: boolean;
  /** The label of the way back (default: "Online"). */
  backLabel?: string;
  /** The button "Challenge" of slice 3; never shown for a contact that is hidden. */
  challenge?: React.ReactNode;
  notice?: React.ReactNode;
  timeZone?: string;
  onBack: () => void;
  /** Called with the trimmed, non-empty, changed name. */
  onRename: (name: string) => void;
  onSetIpHidden: (hidden: boolean) => void;
  onSetHidePresence: (hide: boolean) => void;
  onDelete: () => void;
}

export function ContactPage(props: ContactPageProps): React.JSX.Element {
  const { t, language } = useOnlineT();
  const { contact } = props;
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState(contact.name);
  const input = useRef<HTMLInputElement>(null);
  const renameButton = useRef<HTMLButtonElement>(null);
  const wasRenaming = useRef(false);
  useEffect(() => {
    if (renaming) input.current?.focus();
    else if (wasRenaming.current) renameButton.current?.focus();
    wasRenaming.current = renaming;
  }, [renaming]);

  const startRename = (): void => {
    setDraft(contact.name);
    setRenaming(true);
  };
  const trimmed = draft.trim();
  const save = (): void => {
    if (trimmed === '') return; // the store refuses an empty name
    if (trimmed !== contact.name) props.onRename(trimmed);
    setRenaming(false);
  };
  const ipOn = props.globalHideIp || contact.ipChoice === 'hidden';
  const hidden = contact.hidePresence;
  return (
    <main className="ml-ol-page">
      <a
        className="ml-ol-back"
        href={hrefOf('lobby')}
        onClick={(e) => {
          e.preventDefault();
          props.onBack();
        }}
      >
        <Ico name="back" />
        {props.backLabel ?? t('online.lobby.title')}
      </a>
      {props.notice}
      {renaming ? (
        <>
          <div className="ml-ol-inline">
            <Field
              label={t('online.contact.rename.label')}
              hint={t('online.contact.rename.hint')}
              value={draft}
              onChange={setDraft}
              inputRef={input}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setRenaming(false);
                if (e.key === 'Enter') save();
              }}
            />
          </div>
          <div className="ml-ol-pair">
            <button type="button" className="ml-btn ml-btn--primary" {...(trimmed === '' ? { 'aria-disabled': 'true' as const } : {})} onClick={save}>
              <span>{t('online.contact.rename.save')}</span>
            </button>
            <button type="button" className="ml-btn" onClick={() => setRenaming(false)}>
              <span>{t('online.common.cancel')}</span>
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="ml-sheet__head">
            <h1 className="ml-ol-page__title">{contact.name}</h1>
            <button type="button" ref={renameButton} className="ml-btn ml-btn--quiet" onClick={startRename}>
              <Ico name="edit" />
              <span>{t('online.contact.rename.button')}</span>
            </button>
          </div>
          <PresenceTag kind={props.presenceKind} />
          <p className="ml-ol-muted">{t('online.contact.added_on', { date: formatDate(contact.createdAt, language, props.timeZone) })}</p>
        </>
      )}
      {!hidden && props.challenge && <div className="ml-ol-stack">{props.challenge}</div>}
      {hidden && (
        <p className="ml-ol-muted" role="note">
          {t('online.contact.hidden_note')}
        </p>
      )}
      <div className="ml-ol-cols ml-ol-cols--narrow">
        <div className="ml-ol-col">
          <div className="ml-ol-rows">
            <SwitchRow
              label={t('online.consent.details.choices.contact_hide_ip')}
              desc={props.globalHideIp ? t('online.contact.ip_global_note') : t('online.contact.hide_ip.text', { name: contact.name })}
              checked={ipOn}
              state={ipOn ? t('online.privacy.state_on') : t('online.privacy.state_off')}
              disabled={props.globalHideIp}
              onChange={props.onSetIpHidden}
            />
            <SwitchRow
              label={t('online.contact.hide.label')}
              desc={t('online.contact.hide.text')}
              checked={hidden}
              state={hidden ? t('online.privacy.state_on') : t('online.privacy.state_off')}
              onChange={props.onSetHidePresence}
            />
          </div>
          <div className="ml-ol-stack">
            <button type="button" className="ml-btn" onClick={props.onDelete}>
              <Ico name="trash" />
              <span>{t('online.contact.delete.button')}</span>
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
