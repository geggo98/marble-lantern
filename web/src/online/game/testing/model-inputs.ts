/**
 * Whether a file of Dafny test vectors still belongs to the model it was generated from. The generators (scripts/online/gen-dafny-vectors.zsh,
 * scripts/online/gen-dafny-start-vectors.zsh) write the sha256 of the model files they read, concatenated in the order of their `cat`, into the field
 * `generator.inputsSha256`. A test compares it with the sha256 of the files as they are now. Do not import it from production code.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

/** The sha256 (hex) of the named files of docs/verification/online-mesh, concatenated in the given order. */
export function modelInputsSha256(files: readonly string[]): string {
  const hash = createHash('sha256');
  for (const f of files) hash.update(readFileSync(new URL(`../../../../../docs/verification/online-mesh/${f}`, import.meta.url)));
  return hash.digest('hex');
}

/** The message of a stale vector file: names the generator command that brings it up to date. */
export const staleVectors = (script: string): string => `the model files changed since the vectors were generated: run scripts/online/${script} and commit both JSON files`;
