/**
 * Step 1 of "Invite a contact": the name that only this device knows (UI spec state 5.1; contacts spec, `createInvite(name)`; ADR 0006 step 1).
 * Origin: the gallery (`invite_name()`). The name is the pairing name of ADR 0006 and never leaves the device.
 * Limits: an empty name creates nothing (the runner throws for it); the button says so with `aria-disabled`, so it keeps its place in the tab order. While the container waits for the runner
 * (`pending`) the button says the same and a tap or Enter does nothing: one invite is one mailbox and one of the 96 slots (review finding 1 of slice 2).
 */
import { useState } from 'react';
import { hrefOf } from '../../online-shell/routes';
import { useOnlineT } from '../i18n/index';
import { Field } from './Field';
import { Ico } from './icons';

export function InviteName(props: { strip: React.ReactNode; onBack: () => void; onCreate: (name: string) => void; notice?: React.ReactNode; pending?: boolean }): React.JSX.Element {
  const { t } = useOnlineT();
  const [name, setName] = useState('');
  const trimmed = name.trim();
  const create = (): void => {
    if (trimmed !== '' && !props.pending) props.onCreate(trimmed);
  };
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
        {t('online.lobby.title')}
      </a>
      <h1 className="ml-ol-page__title">{t('online.invite.title')}</h1>
      {props.notice}
      {props.strip}
      <div className="ml-ol-cols ml-ol-cols--narrow">
        <div className="ml-ol-col">
          <Field
            label={t('online.invite.name.label')}
            hint={t('online.invite.name.hint')}
            value={name}
            onChange={setName}
            onKeyDown={(e) => {
              if (e.key === 'Enter') create();
            }}
          />
          <p>{t('online.invite.name.text')}</p>
          <div className="ml-ol-stack">
            <button type="button" className="ml-btn ml-btn--primary" {...(trimmed === '' || props.pending ? { 'aria-disabled': 'true' as const } : {})} onClick={create}>
              <Ico name="qr" />
              <span>{t('online.invite.name.create')}</span>
            </button>
          </div>
        </div>
      </div>
    </main>
  );
}
