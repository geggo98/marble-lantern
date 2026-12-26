// The link to layer 3, the privacy notice with the imprint (section 16), in the footer, on the About page and on "Online privacy" (UI spec, criterion 56): it opens without the online
// mode. One component, so the three places carry one label; on a phone the play screen hides the footer, and the other two are the way there. Eager shell file.
import { hrefOf } from './routes';
import { useShellT } from './texts';

export function FooterPrivacyLink(): React.JSX.Element {
  const { t } = useShellT();
  return <a href={hrefOf('notice')}>{t('online.shell.footer_privacy')}</a>;
}
