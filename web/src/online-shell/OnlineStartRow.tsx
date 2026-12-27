// The row of the start dialog "New game" that leads to the online lobby (design variant A, approved by the owner on 2026-12-27). Eager shell file.
// A plain link: it connects, preloads and prefetches nothing (ADR 0007, D8); the lobby stays offline until "Go online". The description is no part of the link, so that the link name stays short.
import { useId } from 'react';
import { Icon } from '../ui/primitives';
import { hrefOf } from './routes';
import { useShellT } from './texts';

export function OnlineStartRow(): React.JSX.Element {
  const { t } = useShellT();
  const hintId = useId();
  return (
    <div className="ml-start__way">
      <a className="ml-start__way-link" href={hrefOf('lobby')} aria-describedby={hintId}>
        <span>{t('online.shell.start.label')}</span>
        <Icon name="chevron" />
      </a>
      <p className="ml-start__way-desc" id={hintId}>{t('online.shell.start.hint')}</p>
    </div>
  );
}
