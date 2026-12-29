import { buildXtSend } from "./houdini-protocol.js";

export type AdapterMessage = { action: string; args: Record<string, unknown> };

/** Translate classic CP XT handler names to unified adapter message format. */
export function translateXtToAdapterMessage(
  handler: string,
  args: string[],
  parsePlayer: (str: string) => Record<string, unknown>,
): AdapterMessage | null {
  switch (handler) {
    case "lp": {
      // Load player: playerString%coins%...
      const player = parsePlayer(args[0] ?? "");
      const coins = Number(args[1]) || 0;
      const inventory = (args[5] ?? "").split(",").filter(Boolean).map(Number);
      return {
        action: "load_player",
        args: {
          user: player,
          coins,
          rank: 0,
          inventory,
          buddies: [],
          buddyRequests: [],
          ignores: [],
          furniture: [],
          igloos: [],
        },
      };
    }
    case "jr": {
      // Join room: roomId%playerString1%playerString2%...
      const room = Number(args[0]);
      const users: Record<string, unknown>[] = [];
      for (let i = 1; i < args.length; i++) {
        if (args[i]) {
          users.push(parsePlayer(args[i]));
        }
      }
      return { action: "join_room", args: { room, users } };
    }
    case "ap": {
      // Add player
      const user = parsePlayer(args[0] ?? "");
      return { action: "add_player", args: { user } };
    }
    case "rp": {
      // Remove player
      return { action: "remove_player", args: { user: Number(args[0]) } };
    }
    case "sp": {
      // Send position: userId%x%y
      return {
        action: "send_position",
        args: { id: Number(args[0]), x: Number(args[1]), y: Number(args[2]) },
      };
    }
    case "sf": {
      // Send frame
      return {
        action: "send_frame",
        args: { id: Number(args[0]), frame: Number(args[1]) },
      };
    }
    case "sm": {
      // Send message
      return {
        action: "send_message",
        args: { id: Number(args[0]), message: args[1] ?? "" },
      };
    }
    case "se": {
      // Send emote
      return {
        action: "send_emote",
        args: { id: Number(args[0]), emote: Number(args[1]) },
      };
    }
    case "ss": {
      // Send safe message
      return {
        action: "send_safe",
        args: { id: Number(args[0]), safe: Number(args[1]) },
      };
    }
    case "sb": {
      // Snowball
      return {
        action: "snowball",
        args: { id: Number(args[0]), x: Number(args[1]), y: Number(args[2]) },
      };
    }
    case "up": {
      // Update player (equip item)
      return {
        action: "update_player",
        args: { id: Number(args[0]), slot: args[1], item: Number(args[2]) },
      };
    }
    case "ai": {
      // Add item
      return {
        action: "add_item",
        args: { item: Number(args[0]), coins: Number(args[1]) },
      };
    }
    case "e": {
      return {
        action: "error",
        args: { error: Number(args[0]) },
      };
    }
    case "kick":
    case "k": {
      return {
        action: "kick",
        args: { reason: args[0] ?? "kicked" },
      };
    }
    default: {
      // Forward unhandled XT packets as generic messages
      return {
        action: handler,
        args: { raw: args },
      };
    }
  }
}

/** Build XT packet from adapter action name + args. */
export function buildXtFromAction(
  action: string,
  args: Record<string, unknown>,
  playerId: number,
): string | null {
  const id = String(playerId);
  const internalId = "-1";

  switch (action) {
    case "send_position":
      return buildXtSend("u#sp", internalId, String(args.x), String(args.y));
    case "send_message":
      return buildXtSend("m#sm", internalId, id, String(args.message));
    case "send_emote":
      return buildXtSend("u#se", internalId, String(args.emote));
    case "send_safe":
      return buildXtSend("u#ss", internalId, String(args.safe));
    case "send_frame":
      return buildXtSend("u#sf", internalId, String(args.frame));
    case "snowball":
      return buildXtSend("u#sb", internalId, String(args.x), String(args.y));
    case "join_room":
      return buildXtSend(
        "j#jr",
        internalId,
        String(args.room),
        String(args.x ?? 0),
        String(args.y ?? 0),
      );
    case "add_item":
      return buildXtSend("i#ai", internalId, String(args.item));
    case "update_color":
      return buildXtSend("s#upc", internalId, String(args.item));
    case "update_head":
      return buildXtSend("s#uph", internalId, String(args.item));
    case "update_face":
      return buildXtSend("s#upf", internalId, String(args.item));
    case "update_neck":
      return buildXtSend("s#upn", internalId, String(args.item));
    case "update_body":
      return buildXtSend("s#upb", internalId, String(args.item));
    case "update_hand":
      return buildXtSend("s#upa", internalId, String(args.item));
    case "update_feet":
      return buildXtSend("s#upe", internalId, String(args.item));
    case "update_flag":
      return buildXtSend("s#upl", internalId, String(args.item));
    case "update_photo":
      return buildXtSend("s#upp", internalId, String(args.item));
    case "buddy_request":
      return buildXtSend("b#br", internalId, String(args.id));
    case "buddy_accept":
      return buildXtSend("b#ba", internalId, String(args.id));
    case "ignore_add":
      return buildXtSend("n#an", internalId, String(args.id));
    case "ignore_remove":
      return buildXtSend("n#rn", internalId, String(args.id));
    case "join_igloo":
      return buildXtSend(
        "j#jp",
        internalId,
        String(args.igloo),
        String(args.x ?? 0),
        String(args.y ?? 0),
      );
    case "game_over":
      return buildXtSend("zo", internalId, String(args.coins));
    default:
      return null;
  }
}
