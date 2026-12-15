/**
 * Layer 1 of the consent (W-CONSENT, with the age line of W-AGE and the global warning W-GLOBAL), and layer 2 (W-DETAILS) as sections that expand inside it.
 *
 * Origin: ADR 0007, "Draft UI texts" (every text word for word from the catalog `online.consent.*`), design rules 1 to 4, "Notes for phase P6": the two buttons stay fixed at the bottom,
 * side by side, of the same component and variant; neither is the default button; Enter does nothing until one has focus. UI spec flow 2, criteria 2 and 3.
 * Rationale: the sheet starts on itself, not on a control, so that the first Enter answers nothing; Escape counts as "Not now" (the player did not consent).
 * Limits: the operator's details show as placeholders in angle brackets until a build with `ML_PRIVACY_VALUES_FILE` fills them (UI spec, "Texts and languages", rule 10).
 */
import { hrefOf } from '../../online-shell/routes';
import { useOnlineT } from '../i18n/index';
import type { OnlineKey } from '../i18n/index';
import { fillConstants } from './fill';
import { Ico } from './icons';
import { AnswerPair } from './AnswerPair';
import { OnlineDialog } from './OnlineDialog';

type Block = { p: OnlineKey; dpf?: true } | { ul: OnlineKey[] };
const D = (k: string): OnlineKey => `online.consent.details.${k}` as OnlineKey;
/** The sections of W-DETAILS in the order of the ADR: a heading and its blocks. */
const SECTIONS: { h: OnlineKey; blocks: Block[] }[] = [
  { h: D('goes_where.heading'), blocks: [{ ul: ['game_server', 'stun', 'relay', 'players', 'three', 'pairing', 'invite'].map((n) => D(`goes_where.${n}`)) }] },
  { h: D('how_long.heading'), blocks: [{ p: D('how_long.text') }] },
  { h: D('where.heading'), blocks: [{ p: D('where.text'), dpf: true }] },
  { h: D('device.heading'), blocks: [{ p: D('device.intro') }, { ul: ['identity', 'contacts', 'games', 'consent_note'].map((n) => D(`device.${n}`)) }, { p: D('device.address') }, { p: D('device.backups') }] },
  { h: D('why.heading'), blocks: [{ p: D('why.text') }] },
  {
    h: D('choices.heading'),
    blocks: [
      { p: D('choices.intro_settings') },
      { ul: ['go', 'off', 'hide_ip', 'lobby_only', 'delete_all', 'reset'].map((n) => D(`choices.${n}`)) },
      { p: D('choices.intro_contact') },
      { ul: ['contact_hide_ip', 'contact_hide', 'contact_delete'].map((n) => D(`choices.${n}`)) },
      { p: D('choices.finished_games') },
    ],
  },
  { h: D('responsible.heading'), blocks: [{ p: D('responsible.text') }] },
];

/** A text with `[link]`: the in-app link to layer 3 (W-DETAILS). */
function WithLink({ text, label }: { text: string; label: string }): React.JSX.Element {
  const parts = text.split('[link]');
  return (
    <>
      {parts.map((part, i) => (
        <span key={i}>
          {part}
          {i < parts.length - 1 && <a href={hrefOf('notice')}>{label}</a>}
        </span>
      ))}
    </>
  );
}

/** Layer 2: "More details" with the seven sections of W-DETAILS, each its own native `<details>`; several may be open at once. */
export function Layer2(): React.JSX.Element {
  const { t, language } = useOnlineT();
  const fill = (key: OnlineKey, dpf = false): string => fillConstants(t(key), language, dpf ? 'dpf' : 'revision');
  return (
    <details className="ml-ol-more ml-ol-more--plain">
      <summary>{t('online.consent.layer1.more_details')}</summary>
      <div className="ml-ol-dialog__body">
        {SECTIONS.map((s) => (
          <details key={s.h} className="ml-ol-more">
            <summary>{t(s.h)}</summary>
            <div className="ml-ol-prose">
              {s.blocks.map((b, i) =>
                'ul' in b ? (
                  <ul key={i} className="ml-ol-bullets">
                    {b.ul.map((k) => (
                      <li key={k}>{fill(k)}</li>
                    ))}
                  </ul>
                ) : (
                  <p key={i}>{b.p === D('responsible.text') ? <WithLink text={fill(b.p)} label={t('online.consent.layer1.privacy_notice')} /> : fill(b.p, b.dpf)}</p>
                ),
              )}
            </div>
          </details>
        ))}
      </div>
    </details>
  );
}

export function ConsentSheet(props: { onTurnOn: () => void; onNotNow: () => void }): React.JSX.Element {
  const { t, language } = useOnlineT();
  const fill = (key: OnlineKey): string => fillConstants(t(key), language);
  return (
    <OnlineDialog
      title={t('online.consent.layer1.title')}
      focus="none"
      onEscape={props.onNotNow}
      className="ml-ol-sheet--consent"
      foot={
        <div className="ml-ol-sticky">
          <AnswerPair first={{ label: t('online.consent.layer1.turn_on'), onClick: props.onTurnOn }} second={{ label: t('online.consent.layer1.not_now'), onClick: props.onNotNow }} />
        </div>
      }
    >
      <p>{t('online.consent.layer1.intro')}</p>
      <h3 className="ml-ol-ip__title">{t('online.consent.layer1.what_heading')}</h3>
      <ul className="ml-ol-bullets">
        {(['cloudflare', 'encrypted', 'ip', 'help', 'device'] as const).map((n) => (
          <li key={n}>{t(`online.consent.layer1.bullet_${n}`)}</li>
        ))}
      </ul>
      <div className="ml-netwarn__item" role="note">
        <Ico name="alert" />
        <div className="ml-ol-msg__body">
          <h3 className="ml-ol-ip__title">{t('online.consent.global.title')}</h3>
          <p>{t('online.consent.global.text')}</p>
        </div>
      </div>
      <p>{t('online.consent.layer1.age')}</p>
      <p>{t('online.consent.layer1.settings')}</p>
      <Layer2 />
      <div className="ml-ol-links">
        <a href={hrefOf('notice')}>{t('online.consent.layer1.privacy_notice')}</a>
      </div>
      <p className="ml-ol-fine">{fill('online.consent.layer1.operator')}</p>
    </OnlineDialog>
  );
}
