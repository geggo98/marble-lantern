/**
 * The paste field of the installed app (UI spec state 5.6; criterion 21): the player pastes a link, the app reads only the part from `#i=`.
 * Origin: the contacts spec, "Paste field" (`parsePastedInvite`: reads only the part that starts at the first `#i=`; never throws for user input) and ADR 0006 (the installed iOS app has no address
 * bar and needs a paste field); the gallery (`paste_screen()`).
 * Rationale: the app never reads the clipboard itself; only the player pastes. An error shows only after "Open invite", as the gallery draws it, and goes when the player types again.
 * Limits: the parsed invite goes to the caller, which asks for the name; nothing is stored here.
 */
import { useId, useRef, useState } from 'react';
import { useOnlineT } from '../i18n/index';
import { parsePastedInvite } from '../contacts/invite.ts';
import type { ParsedInvite } from '../crypto/index.ts';
import { Field } from './Field';
import { Ico } from './icons';
import { OnlineDialog } from './OnlineDialog';

export function PasteInvite(props: { onOpen: (invite: ParsedInvite) => void; onCancel: () => void }): React.JSX.Element {
  const { t } = useOnlineT();
  const [value, setValue] = useState('');
  const [invalid, setInvalid] = useState(false);
  const errorId = useId();
  const input = useRef<HTMLInputElement>(null);
  const open = (): void => {
    const parsed = parsePastedInvite(value);
    if (parsed === 'invalid') {
      setInvalid(true);
      input.current?.focus();
      return;
    }
    props.onOpen(parsed);
  };
  return (
    <OnlineDialog
      title={t('online.invite.paste.title')}
      onEscape={props.onCancel}
      foot={
        <div className="ml-ol-pair">
          <button type="button" className="ml-btn ml-btn--primary" onClick={open}>
            <span>{t('online.invite.paste.open')}</span>
          </button>
          <button type="button" className="ml-btn" onClick={props.onCancel}>
            <span>{t('online.common.cancel')}</span>
          </button>
        </div>
      }
    >
      <p>{t('online.invite.paste.text')}</p>
      <Field
        label={t('online.invite.paste.field')}
        value={value}
        onChange={(v) => {
          setValue(v);
          setInvalid(false);
        }}
        invalid={invalid}
        inputRef={input}
        {...(invalid ? { describedBy: errorId } : {})}
        onKeyDown={(e) => {
          if (e.key === 'Enter') open();
        }}
        after={
          invalid ? (
            <p className="ml-ol-field__hint" role="alert" id={errorId}>
              <Ico name="alert" /> {t('online.invite.paste.invalid')}
            </p>
          ) : null
        }
      />
    </OnlineDialog>
  );
}
