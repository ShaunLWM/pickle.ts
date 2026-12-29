import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import { AntiquepenguinAdapter } from "../../src/adapters/antiquepenguin-adapter.js";

const PLAYER = "101|testbot|0|2|413|0|0|0|0|0|0|0|0|0|1|300|250|1|1|30";

type Received = { path: string; frames: string[] };

let server: WebSocketServer;
let localHost = "";
const connections: Received[] = [];

class TestAntiquepenguinAdapter extends AntiquepenguinAdapter {
  protected override readonly loginUrl: string = `${localHost}/login/`;

  protected override async resolveGameUrl(serverName: string): Promise<string> {
    await super.resolveGameUrl(serverName);
    return `${localHost}/play/`;
  }
}

/** Minimal Houdini server that, like Antique Penguin, rejects any verChk other than 153. */
function handle(socket: WebSocket, path: string): void {
  const rec: Received = { path, frames: [] };
  connections.push(rec);
  const send = (s: string) => socket.send(`${s}\0`);
  socket.on("message", (data) => {
    const frame = data.toString().replace(/\0$/, "");
    rec.frames.push(frame);
    switch (true) {
      case frame.includes('action="verChk"'):
        send(
          frame.includes('v="153"')
            ? '<msg t="sys"><body action="apiOK" r="0" /></msg>'
            : '<msg t="sys"><body action="apiKO" r="0" /></msg>',
        );
        break;
      case frame.includes('action="rndK"'):
        send(
          '<msg t="sys"><body action="rndK" r="-1"><k>houdini</k></body></msg>',
        );
        break;
      case frame.includes('action="login"') && path === "/login/":
        send("%xt%l%-1%101%safekey%%100,3%");
        break;
      case frame.includes('action="login"'):
        send("%xt%l%-1%%");
        break;
      case frame.includes("%j#js%"):
        send(
          [
            "%xt%js%-1%0%0%0%0%",
            `%xt%lp%-1%${PLAYER}%500%0%1440%1700000000%30%0%2%None%7%`,
            `%xt%jr%100%100%${PLAYER}%`,
          ].join("\0"),
        );
        break;
    }
  });
}

beforeEach(async () => {
  connections.length = 0;
  server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  server.on("connection", (socket, req) => handle(socket, req.url ?? ""));
  await new Promise<void>((resolve) => server.once("listening", resolve));
  localHost = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("AntiquePenguin adapter", () => {
  it("logs in with verChk 153, parses the bare login reply, and joins Blizzard", async () => {
    const adapter = new TestAntiquepenguinAdapter();
    const result = await adapter.login({ username: "testbot", password: "pw" });

    expect(result.servers).toEqual([{ name: "Blizzard", population: 3 }]);
    expect(result.key).toBe("safekey");

    const users: Record<string, unknown>[] = [];
    let inventory: unknown;
    await adapter.connect("Blizzard", result, {
      timeouts: { authenticationMs: 1000 },
      onMessage: ({ action, args }) => {
        if (action === "join_room")
          users.push(...(args.users as Record<string, unknown>[]));
        if (action === "load_player") inventory = args.inventory;
      },
    });
    adapter.joinIgloo(101);
    await new Promise((resolve) => setTimeout(resolve, 50));
    adapter.disconnect();

    const [login, game] = connections;
    expect(login.path).toBe("/login/");
    expect(login.frames[0]).toContain('<ver v="153" />');
    expect(login.frames[2]).toContain("<nick><![CDATA[testbot]]></nick>");
    expect(game.path).toBe("/play/");
    expect(game.frames[2]).toContain("<nick><![CDATA[testbot]]></nick>");
    expect(game.frames[2]).toMatch(
      /<pword><!\[CDATA\[[0-9a-f]{32}safekey\]\]><\/pword>/,
    );
    expect(game.frames[3]).toBe("%xt%s%j#js%-1%101%safekey%en%");

    expect(game.frames[4]).toBe("%xt%s%j#jp%-1%1101%");
    expect(inventory).toEqual([]);
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      id: 101,
      nickname: "testbot",
      head: 413,
      x: 300,
      y: 250,
      frame: 1,
    });
    expect(users[0].member).toBeUndefined();
  });

  it("lists the Portuguese world name and joins it with pt", async () => {
    const adapter = new TestAntiquepenguinAdapter();
    const result = await adapter.login({
      username: "testbot",
      password: "pw",
      language: "pt",
    });
    expect(result.servers.map((s) => s.name)).toEqual(["Zero Grau"]);

    await adapter.connect("Zero Grau", result, {
      timeouts: { authenticationMs: 1000 },
    });
    adapter.disconnect();
    expect(connections[1].frames[3]).toBe("%xt%s%j#js%-1%101%safekey%pt%");
  });

  it("rejects unknown server names without retry", async () => {
    const adapter = new TestAntiquepenguinAdapter();
    const result = await adapter.login({ username: "testbot", password: "pw" });
    await expect(adapter.connect("Glaciar", result)).rejects.toMatchObject({
      category: "transport_error",
      retryable: false,
    });
  });
});
