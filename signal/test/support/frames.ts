// The exact fields of every server frame, as the spec's table "Server to client" states them.
// This table is written from the spec, not from the output of the Worker (criterion 38).
import type { Frame } from "./client";

const ERROR_CODES = [
  "bad_request",
  "unknown_type",
  "not_claimed",
  "too_many_tokens",
  "token_full",
  "too_large",
  "not_subscribed",
  "no_peer",
  "mailbox_full",
  "mailbox_gone",
  "slot_taken",
  "bad_capability",
  "out_of_order",
  "rate_limited",
  "turn_unavailable",
  "turn_busy",
  "room_unavailable",
  "no_room",
  "server_error",
];
export const ALL_ERROR_CODES: readonly string[] = ERROR_CODES;

const B16 = /^[A-Za-z0-9_-]{22}$/;
const B32 = /^[A-Za-z0-9_-]{43}$/;
const BLOB = /^[A-Za-z0-9_-]{2,21846}$/;
const keys = (o: object) => Object.keys(o).sort();

/** Returns the problems of one server frame; an empty list means that it carries exactly the fields of its row. */
export function frameProblems(f: Frame): string[] {
  const bad: string[] = [];
  const need = (cond: boolean, what: string) => { if (!cond) bad.push(what); };
  const withId = (...rest: string[]) => keys(f).filter((k) => k !== "id").join() === [...rest].sort().join() && (f.id === undefined || Number.isInteger(f.id));
  switch (f.t) {
    case "hello":
      need(keys(f).join() === "limits,relay,stun,t,v,wait", `hello fields ${keys(f)}`);
      need(["turn", "ws", "both"].includes(f.relay), "hello relay");
      need(Number.isInteger(f.wait) && f.wait >= 3000 && f.wait <= 60000, "hello wait");
      need(f.v === 2, "hello v");
      need(JSON.stringify(f.limits) === JSON.stringify({ tokens: 200, blob: 16384, frame: 32768 }), "hello limits");
      need(Array.isArray(f.stun), "hello stun");
      break;
    case "ok":
      need(withId("t"), `ok fields ${keys(f)}`);
      break;
    case "presence":
      need(keys(f).join() === "off,on,t", `presence fields ${keys(f)}`);
      need(Array.isArray(f.on) && f.on.every((x: string) => B16.test(x)), "presence on");
      need(Array.isArray(f.off) && f.off.every((x: string) => B16.test(x)), "presence off");
      break;
    case "relay":
      need(keys(f).join() === "blob,t,token", `relay fields ${keys(f)}`);
      need(B16.test(f.token) && BLOB.test(f.blob), "relay values");
      break;
    case "mailbox":
      need(withId("t", "inviteId", "slots"), `mailbox fields ${keys(f)}`);
      need(B32.test(f.inviteId), "mailbox inviteId");
      need(keys(f.slots).join() === "answer,confirm,offer,sasOkA,sasOkB", `mailbox slots ${keys(f.slots ?? {})}`);
      need(Object.values(f.slots ?? {}).every((v) => v === null || (typeof v === "string" && BLOB.test(v))), "mailbox slot values");
      break;
    case "turn":
      need(withId("t", "iceServers", "ttl"), `turn fields ${keys(f)}`);
      need(f.ttl === 600 && Array.isArray(f.iceServers), "turn values");
      for (const s of f.iceServers ?? []) need(keys(s).every((k) => ["urls", "username", "credential"].includes(k)) && s.urls !== undefined, "iceServer fields");
      break;
    case "room":
      need(withId("t", "token", "ms", "bytes"), `room fields ${keys(f)}`);
      need(B16.test(f.token) && Number.isInteger(f.ms) && f.ms >= 0 && Number.isInteger(f.bytes) && f.bytes >= 0, "room values");
      break;
    case "app":
      need(keys(f).join() === "blob,t,token", `app fields ${keys(f)}`);
      need(B16.test(f.token) && BLOB.test(f.blob), "app values");
      break;
    case "pong":
      need(keys(f).join() === "t", `pong fields ${keys(f)}`);
      break;
    case "error": {
      const expected = f.code === "rate_limited" ? ["t", "code", "retryAfter"] : ["t", "code"];
      // An error to an app frame names the room token (spec, review finding P8); other errors carry none.
      const noToken = { ...f } as Record<string, unknown>;
      delete noToken.token;
      need(keys(noToken).filter((k) => k !== "id").join() === [...expected].sort().join() && (f.id === undefined || Number.isInteger(f.id)), `error fields ${keys(f)}`);
      need(f.token === undefined || B16.test(f.token), "error token");
      need(ERROR_CODES.includes(f.code), `error code ${f.code}`);
      if (f.code === "rate_limited") need(Number.isInteger(f.retryAfter) && f.retryAfter >= 1, "retryAfter");
      break;
    }
    default:
      bad.push(`unknown frame type ${String(f.t)}`);
  }
  return bad;
}
