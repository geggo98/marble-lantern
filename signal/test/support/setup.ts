// Runs after every test of the `workers` project: the credential window lives in the Durable Object's storage, which the tests of one file share,
// and the tests move the clock of the object. A credential that an earlier test issued would count in the window of a later test with another clock.
import { runInDurableObject } from "cloudflare:test";
import { afterEach } from "vitest";
import { stub } from "./client";

afterEach(async () => {
  await runInDurableObject(stub(), (_inst, state) => {
    state.storage.sql.exec("CREATE TABLE IF NOT EXISTS turn_window (id INTEGER PRIMARY KEY, issued TEXT NOT NULL)");
    state.storage.sql.exec("DELETE FROM turn_window");
  });
});
