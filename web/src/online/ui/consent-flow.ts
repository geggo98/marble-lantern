/**
 * The tap on "Turn on online mode" (layer 1) records the consent: shared by the Online tab and the join page.
 * Origin: found by the browser test `criterion 4` in Firefox; UI spec, criterion 4.
 */
import { optIn } from '../contacts/store.ts';

/**
 * Stores the consent and goes on as soon as it is recorded: the request for persistent storage that `optIn()` makes afterwards can stay pending (Firefox asks the player), and the tap on
 * "Turn on online mode" must not wait for that answer (found by the browser test `criterion 4` in Firefox).
 */
export async function recordConsent(language: 'en' | 'de'): Promise<void> {
  let recorded!: () => void;
  const recordedSignal = new Promise<void>((resolve) => (recorded = resolve));
  const done = optIn(language, undefined, { onRecorded: recorded });
  void done.catch(() => undefined); // a failure after the record is of no interest; a failure before it comes out of the race
  await Promise.race([recordedSignal, done]);
}
