/**
 * The only dynamic `import()` of the local tier (UI spec, "Loading the tiers", item 1). Eager shell file.
 * Origin: UI spec "Code splitting, network and build": the local tier loads when the player opens the Online tab, "Online privacy", "Finished games" or layer 3.
 * Limits: one load per page; a failed load can be tried again by the next call.
 */
export type LocalEntry = typeof import('../online/ui/local-entry');
let loading: Promise<LocalEntry> | null = null;

export function loadLocal(): Promise<LocalEntry> {
  loading ??= import('../online/ui/local-entry').catch((e: unknown) => {
    loading = null;
    throw e;
  });
  return loading;
}
