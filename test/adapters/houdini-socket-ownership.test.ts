import { describe, expect, it } from "vitest";
import {
  env,
  TestAntiquepenguinAdapter,
  useFakeHoudiniWs,
} from "../helpers/fake-houdini-ws.js";

/** HoudiniAdapter used directly: a newer connect() owns this.ws. */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

useFakeHoudiniWs();

const adapterWs = (adapter: TestAntiquepenguinAdapter) =>
  (adapter as unknown as { ws: { readyState: number } | null }).ws;

describe("HoudiniAdapter socket ownership", () => {
  it("closes the previous socket and keeps the newest on overlapping connects", async () => {
    const adapter = new TestAntiquepenguinAdapter();
    const result = await adapter.login({ username: "testbot", password: "pw" });
    const options = { timeouts: { authenticationMs: 1000 } };

    const first = adapter.connect("Blizzard", result, options);
    const second = adapter.connect("Blizzard", result, options);
    await expect(first).rejects.toBeDefined();
    await second;
    await sleep(50);

    const [newest, ...older] = [...env.gameSockets].reverse();
    for (const socket of older) expect(socket.readyState).toBe(socket.CLOSED);
    expect(adapterWs(adapter)?.readyState).toBe(1);
    expect(() => adapter.send("send_message", { message: "hi" })).not.toThrow();
    adapter.disconnect();
    await sleep(50);
    expect(newest.readyState).toBe(newest.CLOSED);
  });
});
