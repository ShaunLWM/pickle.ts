import type { BaseAdapter } from "../adapters/base-adapter.js";
import { PenguinoriginsAdapter } from "../adapters/penguinorigins-adapter.js";
import { ClientOperationError } from "../errors.js";
import type { ClientOperationOptions } from "../lifecycle.js";
import type { ServerMessages } from "../types/message-types.js";

type RequestFn = <K extends keyof ServerMessages>(
  event: K,
  send: () => void,
  options?: ClientOperationOptions,
  matches?: (args: ServerMessages[K]) => boolean,
) => Promise<ServerMessages[K]>;

/** Operations implemented only by PenguinOrigins' captured protocol. */
export class Penguinorigins {
  constructor(
    private readonly baseAdapter: BaseAdapter,
    private readonly request: RequestFn,
  ) {}

  private get adapter(): PenguinoriginsAdapter {
    if (this.baseAdapter instanceof PenguinoriginsAdapter)
      return this.baseAdapter;
    throw new ClientOperationError({
      category: "unsupported_operation",
      phase: "ready",
      retryable: false,
      message: `${this.baseAdapter.id} does not support PenguinOrigins actions`,
    });
  }

  /**
   * Step onto a room's warp trigger. The server broadcasts send_warp with the
   * player's id and landing position, which updates client.users.
   */
  warp(id: number): void {
    this.adapter.sendWarp(id);
  }

  /**
   * Add party coins earned in a party minigame. The response carries the
   * session's running party coin total, so it is not matched on the amount.
   */
  addPartyCoins(
    coins: number,
    options?: ClientOperationOptions,
  ): Promise<ServerMessages["add_party_coins"]> {
    return this.request(
      "add_party_coins",
      () => this.adapter.addPartyCoins(coins),
      options,
    );
  }

  getCommunityBoard(
    options?: ClientOperationOptions,
  ): Promise<ServerMessages["get_community_board"]> {
    return this.request(
      "get_community_board",
      () => this.adapter.getCommunityBoard(),
      options,
    );
  }
}
