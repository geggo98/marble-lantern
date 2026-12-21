// The catalog of topic 8 (network). Kept apart from topics/network.tsx, as java-web-catalog.ts is, so that a test or a later figure can import
// it without the page. The mesh simulator (MeshSim) brings its own catalog (mesh-sim.{en,de}.json), so this one holds no figure key.
import en from '../i18n/en/network.json';
import de from '../i18n/de/network.json';
import { makeAboutCatalog } from '../i18n/catalog';
import type { SameKeys } from '../i18n/catalog';

export const catalogsMatch: SameKeys<typeof en, typeof de> = true;
export const networkCatalog = makeAboutCatalog({ en, de });
export type NetworkKey = keyof typeof en;
