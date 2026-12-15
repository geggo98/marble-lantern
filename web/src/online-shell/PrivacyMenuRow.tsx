// The row "Online privacy" of the menu and of the side column (UI spec, state 9.1, `privacyRow` of `PlayScreen`). Eager shell file: it stands there before any tier has loaded.
import { hrefOf } from './routes';
import { useShellT } from './texts';

export function PrivacyMenuRow(): React.JSX.Element {
  const { t } = useShellT();
  return (
    <div className="ml-card ml-ol-menurow">
      <a className="ml-btn" href={hrefOf('privacy')}>
        {t('online.shell.menu_privacy.label')}
      </a>
      <p className="ml-hint">{t('online.shell.menu_privacy.hint')}</p>
    </div>
  );
}
