// The place of the notice of an incoming challenge in the page (UI spec, state 7.10): it renders the node that the network tier set, on every screen except the lobby. Eager shell file.
// Origin: UI spec, "Online parts inside eager components"; limits: it holds no text and no code of the online mode, so an offline build drops it with the rest of the shell.
import { useIncomingNotice } from './incoming-store';

export function IncomingNoticeHost(): React.JSX.Element | null {
  const node = useIncomingNotice();
  return node === null ? null : <>{node}</>;
}
