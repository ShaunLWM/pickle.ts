import { describe, expect, it } from "vitest";
import {
  env,
  TestAntiquepenguinAdapter,
  useFakeHoudiniWs,
} from "../helpers/fake-houdini-ws.js";

useFakeHoudiniWs({ requiredVersion: "153" });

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

    const [login, game] = env.received;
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
    expect(env.received[1].frames[3]).toBe("%xt%s%j#js%-1%101%safekey%pt%");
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
