// The link to layer 3, the privacy notice with the imprint (section 16): in the footer, at the end of the start dialog "New game", on the About page, on "Online privacy" and in the footer of the join
// page (UI spec, criterion 56 and "Online parts inside eager components", rule 4). It opens without the online mode. One component, so the five places carry one label; on a phone the play screen hides the footer, and
// the start dialog, the About page and "Online privacy" are the way there. Eager shell file.
// The join page passes `newTabHref`, the app's address of the notice: the link then opens a new tab, so the invite that the page holds in memory survives.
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
