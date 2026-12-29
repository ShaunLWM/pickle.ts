import { describe, expect, it } from "vitest";
import type { BaseAdapter } from "../src/adapters/base-adapter.js";
import { Client } from "../src/client.js";
import type { ClientDisconnectInfo } from "../src/lifecycle.js";
import {
  env,
  PLAYER,
  resumeReading,
  TestAntiquepenguinAdapter,
  useFakeHoudiniWs,
} from "./helpers/fake-houdini-ws.js";

/**
 * Regression tests for the client/session races found by the TLA-ts model:
 * a disconnect() during connect(), a previous socket's late events landing on
 * a newer or ended session, and connect() while connected leaking the old socket.
 */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

useFakeHoudiniWs();

type AdapterWs = {
  emit(event: string, data: Buffer): void;
  readyState: number;
} | null;

const adapterWs = (adapter: TestAntiquepenguinAdapter): AdapterWs =>
  (adapter as unknown as { ws: AdapterWs }).ws;

async function loggedInClient() {
  const client = new Client("AntiquePenguin");
  const adapter = new TestAntiquepenguinAdapter();
  (client as unknown as { adapter: BaseAdapter }).adapter = adapter;
  const disconnects: ClientDisconnectInfo[] = [];
  client.on("disconnect", (info: ClientDisconnectInfo) =>
    disconnects.push(info),
  );
  await client.login({ username: "testbot", password: "pw" });
  return { client, adapter, disconnects };
}

function deliverRoomJoin(ws: AdapterWs, room: number): void {
  ws?.emit("message", Buffer.from(`%xt%jr%${room}%${room}%${PLAYER}%\0`));
}

describe("Client session lifecycle", () => {
  it("cancels connect() when disconnect() runs while the game URL resolves", async () => {
    const { client, disconnects } = await loggedInClient();

    const pending = client.connect("Blizzard");
    client.disconnect();

    await expect(pending).rejects.toMatchObject({ category: "aborted" });
    await sleep(50);
    expect(client.connected).toBe(false);
    expect(env.gameSockets).toHaveLength(0);
    expect(disconnects).toHaveLength(1);
    expect(disconnects[0].intentional).toBe(true);
  });

  it("ignores the previous socket's late close after a retry", async () => {
    env.stallConnection = 1;
    const { client, disconnects } = await loggedInClient();

    await expect(
      client.connect("Blizzard", { timeouts: { initialStateMs: 100 } }),
    ).rejects.toMatchObject({ category: "initial_state_timeout" });
    disconnects.length = 0;

    await client.connect("Blizzard");
    resumeReading(env.gameSockets[0]);
    await sleep(100);

    expect(env.gameSockets[0].readyState).toBe(env.gameSockets[0].CLOSED);
    expect(client.connected).toBe(true);
    expect(client.room).toBe(100);
    expect(disconnects).toEqual([]);
    client.disconnect();
  });

  it("ignores room joins from a connect() that already failed", async () => {
    env.stallConnection = 1;
    const { client, adapter } = await loggedInClient();
    let staleWs: AdapterWs = null;

    await expect(
      client.connect("Blizzard", {
        timeouts: { initialStateMs: 100 },
        onLifecycleUpdate: ({ phase }) => {
          if (phase === "awaiting_initial_state") staleWs = adapterWs(adapter);
        },
      }),
    ).rejects.toMatchObject({ category: "initial_state_timeout" });
    expect(staleWs).not.toBeNull();
    deliverRoomJoin(staleWs, 200);
    await sleep(20);

    expect(client.room).toBeNull();
  });

  it("closes the previous socket when connect() runs while connected", async () => {
    const { client, disconnects } = await loggedInClient();

    await client.connect("Blizzard");
    await client.connect("Blizzard");
    await sleep(50);

    expect(env.gameSockets).toHaveLength(2);
    expect(env.gameSockets[0].readyState).toBe(env.gameSockets[0].CLOSED);
    expect(env.gameSockets[1].readyState).toBe(env.gameSockets[1].OPEN);
    expect(client.connected).toBe(true);
    expect(disconnects.map((d) => d.intentional)).toEqual([true]);
    client.disconnect();
  });

  it("lets a connect() issued right after disconnect() own the session", async () => {
    const { client, disconnects } = await loggedInClient();

    const first = client.connect("Blizzard");
    client.disconnect();
    const second = client.connect("Blizzard");

    await expect(first).rejects.toMatchObject({ category: "aborted" });
    await second;
    await sleep(50);

    expect(client.connected).toBe(true);
    expect(client.room).toBe(100);
    expect(env.gameSockets).toHaveLength(1);
    expect(env.gameSockets[0].readyState).toBe(env.gameSockets[0].OPEN);
    expect(disconnects).toHaveLength(1);
    client.disconnect();
  });

  it("cancels a connect() started re-entrantly from a disconnect listener", async () => {
    const { client } = await loggedInClient();
    await client.connect("Blizzard");
    let inner: Promise<void> | undefined;
    client.once("disconnect", () => {
      inner = client.connect("Blizzard");
      inner.catch(() => {}); // asserted below, after the outer connect()
    });

    await client.connect("Blizzard");
    await expect(inner).rejects.toMatchObject({ category: "aborted" });
    await sleep(50);

    expect(env.gameSockets).toHaveLength(2);
    expect(env.gameSockets[0].readyState).toBe(env.gameSockets[0].CLOSED);
    expect(env.gameSockets[1].readyState).toBe(env.gameSockets[1].OPEN);
    expect(client.connected).toBe(true);
    client.disconnect();
  });

  it("ignores room joins from a superseded session", async () => {
    const { client, adapter } = await loggedInClient();
    await client.connect("Blizzard");
    const firstWs = adapterWs(adapter);

    await client.connect("Blizzard");
    deliverRoomJoin(firstWs, 200);
    await sleep(20);

    expect(env.gameSockets[0].readyState).toBe(env.gameSockets[0].CLOSED);
    expect(client.room).toBe(100);
    client.disconnect();
  });
});
