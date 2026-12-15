// The link to layer 3, the privacy notice, in the footer (UI spec, criterion 56): it opens without the online mode. Eager shell file.
import { hrefOf } from './routes';
import { useShellT } from './texts';

export function FooterPrivacyLink(): React.JSX.Element {
  const { t } = useShellT();
  return <a href={hrefOf('notice')}>{t('online.shell.footer_privacy')}</a>;
}
