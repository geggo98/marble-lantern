// The place of the notice of an incoming challenge in the page (UI spec, state 7.10): it renders the node that the network tier set, on every screen except the lobby, and holds the polite region
// that announces its sentence. Eager shell file.
// Origin: UI spec, "Online parts inside eager components" and "Accessibility", rule 3 (the page's one polite region gets one sentence per change of state); review of slice 3 (the notice was never announced).
// Rationale: the notice stands over the Play tab and About too, which have no online announcer; the region is here, present before its sentence, so that a screen reader notices the change.
// Limits: it holds no text and no code of the online mode, so an offline build drops it with the rest of the shell; the sentence comes from the network tier.
import { useIncomingNotice, useNoticeAnnouncement } from './incoming-store';

/** `announcer` false: the play screen of an online game is the page's one polite region and says the sentence itself (criterion 67); the notice still stands here. */
export function IncomingNoticeHost({ announcer = true }: { announcer?: boolean }): React.JSX.Element {
  const node = useIncomingNotice();
  const sentence = useNoticeAnnouncement();
  return (
    <>
      {announcer && (
        <p className="ml-visually-hidden" role="status">
          {sentence}
        </p>
      )}
      {node === null ? null : <>{node}</>}
    </>
  );
}
