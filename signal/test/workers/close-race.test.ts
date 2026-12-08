// Regression tests for review finding G2-4. Spec: docs/plans/2026-12-06-signal-worker.spec.md, 'Security goals' (e) relay
// ("reaches each other connection that holds the token ... a receiver that closes first loses it"), (c) C5; ADR 0006,
// 'Deadline and lifetimes' (A deletes the mailbox with capA on abort or cancel). Every expected value comes from there:
// a frame that arrived before the client's Close frame takes effect like any other frame.
import { afterEach, describe, expect, it } from "vitest";
import { blobOfSize, CAP_A, closeAll, connect, freshB16, freshB32, VER_A, type Client } from "../support/client";

afterEach(closeAll);

describe("G2-4: frames sent right before the client's Close frame take effect", () => {
  // G2-4; expected: spec goal (e) relay, a relay reaches every other holder; adds the branch of webSocketMessage that handles a frame while readyState is CLOSING.
  it("5 relays followed at once by close(1000) all reach the other holder", async () => {
    const [A, B] = [await connect(), await connect()] as [Client, Client];
    const T = freshB16();
    await A.request({ t: "subscribe", tokens: [T] });
    await B.request({ t: "subscribe", tokens: [T] });
    const blobs = [1, 2, 3, 4, 5].map((i) => blobOfSize(10, i));
    for (const blob of blobs) A.send({ t: "relay", token: T, blob });
    A.ws.close(1000);
    await B.waitFor((f) => f.t === "relay" && f.blob === blobs[4], 3000).catch(() => undefined);
    expect(B.frames.filter((f) => f.t === "relay").map((f) => f.blob)).toEqual(blobs);
  });

  // G2-4; expected: ADR 0006 mailbox slots (an accepted write is stored); adds the same readyState branch for mailbox.write.
  it("a mailbox.write followed at once by close(1000) is stored", async () => {
    const A = await connect();
    const inviteId = freshB32();
    const blob = blobOfSize(10, 0x31);
    A.send({ t: "mailbox.write", inviteId, slot: "offer", blob, verifier: VER_A });
    A.ws.close(1000);
    await A.waitClosed();
    const R = await connect();
    expect(await R.request({ t: "mailbox.get", inviteId })).toMatchObject({ t: "mailbox", slots: { offer: blob } });
  });

  // G2-4; expected: ADR 0006 'Deadline and lifetimes' (capA deletes the mailbox); adds the same readyState branch for mailbox.delete.
  it("a mailbox.delete with capA followed at once by close(1000) deletes the mailbox", async () => {
    const A = await connect();
    const inviteId = freshB32();
    expect((await A.request({ t: "mailbox.write", inviteId, slot: "offer", blob: blobOfSize(10, 0x31), verifier: VER_A })).t).toBe("ok");
    A.send({ t: "mailbox.delete", inviteId, cap: CAP_A });
    A.ws.close(1000);
    await A.waitClosed();
    const R = await connect();
    expect(await R.request({ t: "mailbox.get", inviteId })).toMatchObject({ t: "error", code: "mailbox_gone" });
  });
});
