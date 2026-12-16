/**
 * Layer 3 of the consent: the privacy notice, one page per language, built from `docs/online-privacy-page.md` (virtual module `virtual:privacy-page`).
 *
 * Origin: UI spec, "Texts and languages", rule 10, state 2.6, criteria 56 and 77; ADR 0007, row S12 and "Outline of the privacy notice page". It opens without the online mode and
 * without the network tier. The operator's details come from the build (`ML_PRIVACY_VALUES_FILE`); the square brackets are filled from the constants of `consent.ts`.
 * Limits: P6 changes no wording of the page; a change goes through the file and its rules for maintainers.
 */
import page from 'virtual:privacy-page';
import { useOnlineT } from '../i18n/index';
import { fillConstants } from './fill';
import { InlineText } from './InlineText';

type Block = (typeof page)['en'][number]['blocks'][number];

function Blocks({ blocks, fill }: { blocks: Block[]; fill: (s: string) => string }): React.JSX.Element {
  return (
    <>
      {blocks.map((b, i) => {
        if (b.t === 'p') return <p key={i}><InlineText text={fill(b.text)} /></p>;
        if (b.t === 'ul') {
          return (
            <ul key={i} className="ml-ol-bullets">
              {b.items.map((item, j) => <li key={j}><InlineText text={fill(item)} /></li>)}
            </ul>
          );
        }
        const hasHead = b.head.some((c) => c !== '');
        return (
          <table key={i} className="ml-ol-table">
            {hasHead && <thead><tr>{b.head.map((c, j) => <th key={j} scope="col"><InlineText text={fill(c)} /></th>)}</tr></thead>}
            <tbody>
              {b.rows.map((r, j) => (
                <tr key={j}>
                  {r.map((c, k) => (k === 0 && !hasHead ? <th key={k} scope="row"><InlineText text={fill(c)} /></th> : <td key={k}><InlineText text={fill(c)} /></td>))}
                </tr>
              ))}
            </tbody>
          </table>
        );
      })}
    </>
  );
}

export function PrivacyNoticePage(): React.JSX.Element {
  const { t, language } = useOnlineT();
  const sections = page[language];
  const fill = (s: string): string => fillConstants(s, language);
  const goBack = (e: React.MouseEvent): void => {
    if (window.history.length > 1) {
      e.preventDefault();
      window.history.back();
    }
  };
  return (
    <main className="ml-ol-page">
      <a className="ml-ol-back" href="#/play" onClick={goBack}>
        <svg className="ml-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 6l-6 6 6 6" /></svg>
        {t('online.notice.back')}
      </a>
      <h1 className="ml-ol-page__title">{t('online.notice.title')}</h1>
      <p className="ml-ol-muted">{fill(t('online.privacy.text_version'))}</p>
      <div className="ml-ol-cols ml-ol-cols--narrow">
        <div className="ml-ol-col ml-ol-prose">
          <nav aria-label={t('online.notice.contents')}>
            <ol className="ml-ol-toc">
              {sections.map((s) => (
                <li key={s.n}>
                  <a
                    href="#/privacy-notice"
                    onClick={(e) => {
                      e.preventDefault(); // the fragment is the router: the link scrolls, it does not navigate
                      document.getElementById(`notice-${s.n}`)?.scrollIntoView?.({ block: 'start' });
                    }}
                  >
                    {`${s.n}. ${s.title}`}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
          {sections.map((s) => (
            <section key={s.n} aria-labelledby={`notice-${s.n}`}>
              <h2 className="ml-ol-section__title" id={`notice-${s.n}`}>
                {`${s.n}. ${s.title}`}
              </h2>
              <Blocks blocks={s.blocks} fill={fill} />
            </section>
          ))}
        </div>
      </div>
    </main>
  );
}
