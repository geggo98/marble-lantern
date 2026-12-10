import { describe, expect, it } from "vitest";
import {
  CONNECT_DELAY_MAX_MS,
  CONNECT_DELAY_MIN_MS,
  DAY_BYTES_PER_TOKEN,
  LONG_IDLE_TIMEOUT_MS,
  MAX_DAY_RECORDS,
  MAX_OPEN_ROOMS_PER_PSEUDONYM,
  ROOM_BYTES,
  ROOM_TTL_MS,
  TRAFFIC_LIMIT_BYTES,
  TRAFFIC_WINDOW_MS,
  TURN_WINDOW_MAX,
  TURN_WINDOW_MS,
  connectDelayMs,
} from "../../src/limits";

// Oracle: spec sections "Connect delay" (formula), "Connections" (traffic limit, long idle timeout), "TURN credentials" (credential window),
// "Relay mode and the WebSocket relay" (rooms) and criteria 53 to 56, 59, 61, 62. The numbers are written here from the spec, not read from the code.
describe("constants of the owner's decisions D9 to D12 (spec)", () => {
  it("have the values of the spec", () => {
    expect({
      window: [TURN_WINDOW_MS, TURN_WINDOW_MAX],
      delay: [CONNECT_DELAY_MIN_MS, CONNECT_DELAY_MAX_MS],
      longIdle: LONG_IDLE_TIMEOUT_MS,
      traffic: [TRAFFIC_LIMIT_BYTES, TRAFFIC_WINDOW_MS],
      room: [ROOM_TTL_MS, ROOM_BYTES, DAY_BYTES_PER_TOKEN, MAX_OPEN_ROOMS_PER_PSEUDONYM, MAX_DAY_RECORDS],
    }).toEqual({
      window: [600_000, 10],
      delay: [3_000, 60_000],
      longIdle: 1_800_000,
      traffic: [1_000_000, 600_000],
      room: [7_200_000, 4_000_000, 16_000_000, 3, 10_000],
    });
  });
});

describe("connectDelayMs (spec 'Connect delay', criterion 53)", () => {
  // criterion 53: 3,000 ms for n = 0 and n = 60; 4,000 ms for n = 61 and 80; 5,000 ms for n = 81; 59,000 ms for n = 1,180; 60,000 ms for n = 1,181 and 5,000
  const table: [number, number][] = [
    [0, 3_000], [1, 3_000], [59, 3_000], [60, 3_000],
    [61, 4_000], [62, 4_000], [80, 4_000],
    [81, 5_000], [100, 5_000], [101, 6_000],
    [1_179, 59_000], [1_180, 59_000],
    [1_181, 60_000], [1_200, 60_000], [5_000, 60_000], [1_000_000, 60_000],
  ];
  for (const [n, ms] of table) it(`n = ${n} gives ${ms} ms`, () => expect(connectDelayMs(n)).toBe(ms));
  it("never falls below 3,000 ms or exceeds 60,000 ms, and never falls when the load rises", () => {
    let last = 0;
    for (let n = 0; n <= 1_300; n++) {
      const d = connectDelayMs(n);
      expect(d).toBeGreaterThanOrEqual(3_000);
      expect(d).toBeLessThanOrEqual(60_000);
      expect(d).toBeGreaterThanOrEqual(last);
      last = d;
    }
  });
});
