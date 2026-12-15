// The tab "Online" of the header navigation (UI spec, state 1.1). Eager shell file.
import { hrefOf } from './routes';
import { useShellT } from './texts';

export function OnlineTab({ current }: { current: boolean }): React.JSX.Element {
  const { t } = useShellT();
  return (
    <a className="ml-nav__link" href={hrefOf('lobby')} {...(current ? { 'aria-current': 'page' as const } : {})}>
      {t('online.shell.nav.online')}
    </a>
  );
}
