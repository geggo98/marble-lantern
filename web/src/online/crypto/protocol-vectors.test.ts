/**
 * Layer C (spec criteria 17 to 22): byte-exact protocol vectors from the independent generator.
 * BLOCKED: `scripts/online/gen-protocol-vectors.py` and `vectors/protocol-v1.json` do not exist yet; the spec assigns them to a
 * different agent run (the generator author), and the builder must not write them (criterion 22). The schema of the file is
 * defined by that author, so these tests cannot be written before it exists.
 */
import { describe, it } from 'vitest';

describe('layer C protocol vectors (blocked: generator not written)', () => {
  it.todo('criterion 19: Derand pairing functions reproduce every output of protocol-v1.json byte for byte, both SAS cases');
  it.todo('criterion 20: presence functions reproduce tokens, subscription sets (n = 8, 100) and connection IDs');
  it.todo('criterion 21: session functions reproduce signalling blobs 0x01 to 0x0A, T0, handshake messages, TH1 to TH5, finished MACs, data keys, first records');
});
