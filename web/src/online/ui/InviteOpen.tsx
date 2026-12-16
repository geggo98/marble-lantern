/**
 * The invite once it exists: "Preparing", then the QR code, the link, copy and share (UI spec states 5.2 to 5.5, 5.12 and 10.3).
 *
 * Origin: the spec's flow 5 and its table "Results of `copyInvite()` and `shareInvite()`"; criterion 19 (the QR code and the link appear only after `phase` leaves `preparing`; copy and share act
 * only on a tap; "Link copied" is announced and clears after 2 s) and criterion 82 (`failed` never shows "Link copied"); the gallery (`invite_open()`, `invite_preparing()`); contacts spec,
 * "Sharing and copying" and "Invite link and share text".
 * Rationale: a share or copy that the app starts on its own would send the invite secret into a channel the player did not choose, so both functions run in a tap handler only. The page's one
 * status region is the announcer of the screen (criterion 67), so the line under the link is plain text and the container's announcer gets the sentence.
 * Limits: "for the rest of the page load" is module memory (`copyGone`, `shareGone`): a function that answered `unsupported` is not offered again until the page loads anew. A phase `invite-open` without a
 * link (the runner could not build one) draws as "Preparing". The day an invite is valid until is the pairing deadline minus the 24 hours of the second day (`pairing-runner.ts`, `fromRecord`).
 */
import { useEffect, useRef, useState } from 'react';
import { hrefOf } from '../../online-shell/routes';
import { useOnlineT } from '../i18n/index';
import type { OnlineKey } from '../i18n/index';
import { copyInvite, shareInvite } from '../contacts/share.ts';
import type { CopyOutcome, ShareOutcome } from '../contacts/share.ts';
import { shareText } from '../contacts/invite.ts';
import { Ico } from './icons';
import { QrCode } from './QrCode';
import { formatWhen } from './time';

const DAY_MS = 86_400_000;

export interface InviteOpenProps {
  name: string;
  view: { phase: 'preparing' | 'invite-open'; link?: string; qr?: { size: number; modules: Uint8Array }; deadline: number; waitingForServer: boolean };
  /** The compact `ConnectionStrip`, built by the container. */
  strip: React.ReactNode;
  /** This tab is activated but not connected: the line of state 5.12 says that the invite still works. */
  disconnected: boolean;
  /** The host of the app, named in the share text. */
  host: string;
  now?: number;
  timeZone?: string;
  onBack: () => void;
  onCancel: () => void;
  /** One sentence for the announcer of the page; the empty string clears it. */
  onAnnounce: (sentence: string) => void;
  /** What this browser can do; the default looks at `navigator` without calling anything. */
  can?: { copy: boolean; share: boolean };
  copy?: (url: string) => Promise<CopyOutcome>;
  share?: (data: { url: string; text: string }) => Promise<ShareOutcome>;
}

let copyGone = false;
let shareGone = false;
export function resetInviteCapabilitiesForTests(): void {
  copyGone = false;
  shareGone = false;
}
const detect = (): { copy: boolean; share: boolean } => ({
  copy: typeof navigator !== 'undefined' && typeof navigator.clipboard?.writeText === 'function',
  share: typeof navigator !== 'undefined' && typeof navigator.share === 'function',
});

type Tip = '' | 'copied' | 'copy_failed' | 'share_unsupported' | 'share_failed';
const TIP_KEY: Record<Exclude<Tip, ''>, OnlineKey> = {
  copied: 'online.invite.copied',
  copy_failed: 'online.common.copy_failed',
  share_unsupported: 'online.invite.share_unsupported',
  share_failed: 'online.invite.share_failed',
};

export function InviteOpen(props: InviteOpenProps): React.JSX.Element {
  const { t, language } = useOnlineT();
  const { view } = props;
  const can = props.can ?? detect();
  const [, bump] = useState(0);
  const [tip, setTip] = useState<Tip>('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const shareButton = useRef<HTMLButtonElement>(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  const now = props.now ?? Date.now();
  const validUntil = formatWhen(view.deadline - DAY_MS, now, language, props.timeZone);
  const link = view.phase === 'invite-open' ? view.link : undefined;
  const canCopy = can.copy && !copyGone;
  const canShare = can.share && !shareGone;

  const say = (next: Tip): void => {
    clearTimeout(timer.current);
    setTip(next);
    props.onAnnounce(next === '' ? '' : t(TIP_KEY[next]));
    if (next === 'copied') {
      timer.current = setTimeout(() => {
        setTip('');
        props.onAnnounce('');
      }, 2000);
    }
  };
  const doCopy = async (url: string): Promise<void> => {
    const r = await (props.copy ?? copyInvite)(url);
    if (r === 'copied') say('copied');
    else if (r === 'failed') say('copy_failed');
    else {
      copyGone = true;
      say('');
      bump((n) => n + 1);
    }
  };
  const doShare = async (url: string): Promise<void> => {
    const r = await (props.share ?? shareInvite)({ url, text: shareText(t('online.invite.share_text'), props.host) });
    if (r === 'cancelled') shareButton.current?.focus();
    else if (r === 'failed') say('share_failed');
    else if (r === 'unsupported') {
      shareGone = true;
      say(copyGone || !can.copy ? '' : 'share_unsupported');
      bump((n) => n + 1);
    }
  };

  const back = (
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
  );
  const title = <h1 className="ml-ol-page__title">{t('online.invite.for', { name: props.name })}</h1>;
  const cancel = (
    <button type="button" className="ml-btn" onClick={props.onCancel}>
      <span>{t('online.invite.open.cancel')}</span>
    </button>
  );

  if (link === undefined || view.qr === undefined) {
    return (
      <main className="ml-ol-page">
        {back}
        {title}
        {props.strip}
        <div className="ml-ol-cols ml-ol-cols--narrow">
          <div className="ml-ol-col">
            <div className="ml-ol-msg">
              <Ico name="wait" />
              <div className="ml-ol-msg__body">
                <span className="ml-ol-who">
                  <span className="ml-spinner" aria-hidden="true" />
                  {t('online.invite.preparing')}
                </span>
              </div>
            </div>
            {view.waitingForServer && (
              <div className="ml-ol-msg">
                <Ico name="info" />
                <div className="ml-ol-msg__body">{t('online.invite.server_full')}</div>
              </div>
            )}
            {cancel}
          </div>
        </div>
      </main>
    );
  }

  const nothingToTap = !canCopy && !canShare;
  return (
    <main className="ml-ol-page">
      {back}
      {title}
      {props.strip}
      {props.disconnected && (
        <div className="ml-ol-msg" role="note">
          <Ico name="wait" />
          <div className="ml-ol-msg__body">{t('online.invite.still_works', { when: validUntil, name: props.name })}</div>
        </div>
      )}
      <div className="ml-ol-cols">
        <div className="ml-ol-col">
          <p>{t('online.invite.open.in_person', { name: props.name })}</p>
          <div className="ml-ol-qr">
            <QrCode qr={view.qr} label={t('online.invite.open.qr_label', { name: props.name })} />
            <p className="ml-ol-qr__note">{t('online.invite.open.qr_note', { name: props.name })}</p>
          </div>
        </div>
        <div className="ml-ol-col">
          <h2 className="ml-ol-section__title">{t('online.invite.open.link_heading')}</h2>
          <p className="ml-ol-small">{t('online.invite.open.link_warning')}</p>
          {nothingToTap ? (
            <>
              <p className="ml-ol-small">{t('online.invite.no_copy')}</p>
              <p className="ml-ol-linkbox">{link}</p>
            </>
          ) : (
            <div className="ml-ol-copy">
              {canCopy && (
                <button type="button" className="ml-btn" onClick={() => void doCopy(link)}>
                  <Ico name={tip === 'copied' ? 'check' : 'copy'} />
                  <span>{t('online.invite.open.copy')}</span>
                </button>
              )}
              {canShare && (
                <button type="button" ref={shareButton} className="ml-btn" onClick={() => void doShare(link)}>
                  <Ico name="share" />
                  <span>{t('online.invite.open.share')}</span>
                </button>
              )}
              <p className="ml-ol-copy__tip">
                {tip === 'copied' && <Ico name="check" />}
                {tip === '' ? '' : t(TIP_KEY[tip])}
              </p>
            </div>
          )}
          <div className="ml-ol-section">
            <p className="ml-ol-muted">{t('online.invite.open.share_label')}</p>
            <p className="ml-ol-small">{shareText(t('online.invite.share_text'), props.host)}</p>
          </div>
          <p className="ml-ol-muted">{t('online.invite.open.valid', { when: validUntil })}</p>
          {cancel}
        </div>
      </div>
    </main>
  );
}
