/**
 * The link from the offline build (GitHub Pages) to the online lobby of the network version (the build with the online mode). It stands in the footer, at the end of the start dialog, and on the play
 * screen in the row that a build with the online mode uses for "Online privacy": in the side column on a wide screen, in the menu on a small screen (`docs/web-ui.md`, "Link to the network version"). A plain anchor: it sends no request (no fetch, no prefetch, no preconnect), so the policy of the page needs no new source, and it leaves without the opener and without the referrer.
 *
 * Origin: the owner's wish of 2026-12-19; the address comes from the build (`__ML_ONLINE_APP_URL__`, `web/tooling/online-app-url.ts`) and App renders this component only when there is one.
 * Limits: the component trusts `url`; the build has validated it. It lies outside `web/src/online/` and `web/src/online-shell/` on purpose: the offline build holds no source of those two directories.
 */
import { useId } from 'react';
import { Icon } from '../ui/primitives';
import { useLinkT } from './texts';

export function OnlineAppLink({ url, variant }: { url: string; variant: 'footer' | 'menu' | 'start' }): React.JSX.Element {
  const { t } = useLinkT();
  const noticeId = useId();
  // straight to the online lobby (owner's decision of 2026-12-27), which stays offline until "Go online". The fragment is added here: the build holds, and checks, the address without it.
  const href = `${url}#/online`;
  if (variant === 'start') {
    return (
      <div className="ml-start__way ml-online-link">
        <a className="ml-start__way-link" href={href} rel="noopener noreferrer" referrerPolicy="no-referrer" aria-describedby={noticeId}>
          <span>{t('online.link.anchor')}</span>
          <Icon name="chevron" />
        </a>
        <p className="ml-start__way-desc" id={noticeId}>{t('online.link.notice')}</p>
      </div>
    );
  }
  const anchor = (
    <a {...(variant === 'menu' ? { className: 'ml-btn' } : {})} href={href} rel="noopener noreferrer" referrerPolicy="no-referrer">
      {t('online.link.anchor')}
    </a>
  );
  if (variant === 'footer') {
    return (
      <span className="ml-online-link">
        {t('online.link.notice')} {anchor}
      </span>
    );
  }
  return (
    <div className="ml-card ml-online-link">
      {anchor}
      <p className="ml-hint">{t('online.link.notice')}</p>
    </div>
  );
}
