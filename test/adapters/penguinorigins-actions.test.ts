import { describe, expect, it, vi } from "vitest";
import type { BaseAdapter } from "../../src/adapters/base-adapter.js";
import { PenguinoriginsAdapter } from "../../src/adapters/penguinorigins-adapter.js";
import { Client } from "../../src/client.js";

type ClientInternals = {
  adapter: BaseAdapter;
  handleMessage(message: {
    action: string;
    args: Record<string, unknown>;
  }): void;
};

function internals(client: Client): ClientInternals {
  return client as unknown as ClientInternals;
}

function receive(
  client: Client,
  action: string,
  args: Record<string, unknown>,
): void {
  internals(client).handleMessage.call(internals(client), { action, args });
}

describe("PenguinOrigins captured actions", () => {
  it("sends the captured igloo, warp, party and community board payloads", () => {
    const adapter = new PenguinoriginsAdapter();
    const send = vi.spyOn(adapter, "send").mockImplementation(() => {});

    adapter.getIgloos();
    adapter.buyFurniture("451", 1);
    adapter.updateIglooFurniture([
      {
        furnitureId: 451,
        x: 750,
        y: 320,
        rotation: 2,
        frame: 1,
        depth: 320,
        slot: 0,
      },
    ]);
    adapter.sendWarp(3);
    adapter.addPartyCoins(30);
    adapter.getCommunityBoard();

    expect(send.mock.calls).toEqual([
      ["get_igloos", {}],
      ["add_furniture", { furniture: 451 }],
      [
        "update_furniture",
        {
          furniture: [
            { furnitureId: 451, x: 750, y: 320, rotation: 2, frame: 1 },
          ],
        },
      ],
      ["send_warp", { id: 3 }],
      ["add_party_coins", { coins: 30 }],
      ["get_community_board", {}],
    ]);
  });

  it("rejects buying more than one furniture item per request", () => {
    const adapter = new PenguinoriginsAdapter();
    vi.spyOn(adapter, "send").mockImplementation(() => {});

    expect(() => adapter.buyFurniture("451", 2)).toThrowError(
      expect.objectContaining({ category: "unsupported_operation" }),
    );
  });
});

describe("PenguinOrigins client", () => {
  it("resolves buyFurniture on a numeric reply without amount and updates coins", async () => {
    const client = new Client("PenguinOrigins");
    const adapter = internals(client).adapter as PenguinoriginsAdapter;
    vi.spyOn(adapter, "send").mockImplementation(() => {});
    receive(client, "load_player", {
      user: { id: 7, username: "Test Bot" },
      coins: 500,
    });

    const bought = client.buyFurniture("451", 1, { timeoutMs: 1000 });
    receive(client, "add_furniture", { furniture: 451, coins: 400 });

    await expect(bought).resolves.toEqual({ furniture: 451, coins: 400 });
    expect(client.player?.coins).toBe(400);

    receive(client, "game_over", { coins: 401 });
    expect(client.player?.coins).toBe(401);
  });

  it("moves a warped penguin and keeps party coins off the player's coins", async () => {
    const client = new Client("PenguinOrigins");
    const adapter = internals(client).adapter as PenguinoriginsAdapter;
    const send = vi.spyOn(adapter, "send").mockImplementation(() => {});
    const user = { id: 7, username: "Test Bot", x: 100, y: 100, frame: 8 };
    receive(client, "load_player", { user, coins: 500 });
    receive(client, "join_room", { room: 100, users: [user] });

    client.penguinorigins.warp(3);
    receive(client, "send_warp", { id: 7, x: 545, y: 656 });
    expect(send).toHaveBeenCalledWith("send_warp", { id: 3 });
    expect(client.users.get(7)).toMatchObject({ x: 545, y: 656, frame: 1 });

    const party = client.penguinorigins.addPartyCoins(5, { timeoutMs: 1000 });
    receive(client, "add_party_coins", { coins: 35 });
    await expect(party).resolves.toEqual({ coins: 35 });
    expect(client.player?.coins).toBe(500);
  });

  it("rejects PenguinOrigins-only actions on another adapter", () => {
    const client = new Client("CPJourney");

    expect(() => client.penguinorigins.warp(3)).toThrowError(
      expect.objectContaining({
        category: "unsupported_operation",
        retryable: false,
      }),
    );
  });
});
