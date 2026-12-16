/**
 * The interface of the join page `join/index.html` (UI spec states 5.7 to 5.11): the eager part is this file, which imports no online code and no text; the interface itself loads through one
 * `import()` once the fragment has been read (P4 criterion 3: the join page costs no online code before it is needed).
 * Origin: UI spec, "Where the code lives" (`web/src/join-main.ts`, the join page, a separate entry with its own HTML page) and "Loading the tiers".
 */
import { readJoinFragment } from './join-main';

const root = typeof document === 'undefined' ? null : document.getElementById('join-root');
if (root) void import('./online/ui/join-entry').then((entry) => entry.mountJoinPage(root, readJoinFragment));
