// The link to layer 3, the privacy notice with the imprint (section 16), in the footer, on the About page and on "Online privacy" (UI spec, criterion 56): it opens without the online
// mode. One component, so the three places carry one label; on a phone the play screen hides the footer, and the other two are the way there. Eager shell file.
// The join page is a fourth place, in its own footer. It passes `newTabHref`, the app's address of the notice: the link then opens a new tab, so the invite that the page holds in memory survives.
import { hrefOf } from './routes';
import { useShellT } from './texts';

export function FooterPrivacyLink({ newTabHref }: { newTabHref?: string } = {}): React.JSX.Element {
  const { t } = useShellT();
  return (
    <a href={newTabHref ?? hrefOf('notice')} {...(newTabHref === undefined ? {} : { target: '_blank', rel: 'noopener noreferrer' })}>
      {t('online.shell.footer_privacy')}
    </a>
  );
}
