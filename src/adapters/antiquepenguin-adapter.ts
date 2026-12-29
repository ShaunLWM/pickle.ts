import { ClientOperationError } from "../errors.js";
import { HoudiniAdapter } from "./houdini-adapter.js";
import type { AdapterMessage } from "./houdini-packets.js";
import {
  buildXtSend,
  type LoginReply,
  parsePlayerString,
  parseWorldPopulations,
} from "./houdini-protocol.js";
import type { ServersXmlEntry } from "./houdini-servers.js";

/** Ruffle `socketProxy` targets for login.antimonydev.com:6113 and world.antimonydev.com:9876. */
const LOGIN_URL = "wss://ruffle.antimonydev.com/login/";
const GAME_URL = "wss://ruffle.antimonydev.com/play/";
const DEFAULT_LOCALE = "en";

/**
 * Worlds are hardcoded in the play page rather than served as servers.xml.
 * `/` and `/pt/` list the same world 100 under different names and join languages.
 */
const WORLDS: ReadonlyArray<{
  id: number;
  locale: string;
  entry: ServersXmlEntry;
}> = [
  {
    id: 100,
    locale: "en",
    entry: { name: "Blizzard", address: "world.antimonydev.com", port: 9876 },
  },
  {
    id: 100,
    locale: "pt",
    entry: { name: "Zero Grau", address: "world.antimonydev.com", port: 9876 },
  },
];

/**
 * Antique Penguin: Houdini/AS2 over Ruffle WebSockets. Differs from CPZero in the
 * SmartFox version (153), a bare `l%id%key` login reply with no confirmation hash,
 * and room player strings that carry x/y at fields 15/16.
 */
export class AntiquepenguinAdapter extends HoudiniAdapter {
  readonly id: string = "AntiquePenguin";
  protected readonly loginUrl: string = LOGIN_URL;
  protected override readonly sfsVersion: number = 153;

  /** `%xt%l%-1%{playerId}%{loginKey}%%{worldPopulations}%` */
  protected override parseLoginReply(args: string[]): LoginReply {
    return {
      playerId: Number(args[0]),
      loginKey: args[1] ?? "",
      confirmationHash: "",
      rawLoginData: "",
      worlds: parseWorldPopulations(args[3] ?? ""),
    };
  }

  /**
   * `id|nick|approval|color|head|face|neck|body|hand|feet|flag|photo|?|?|?|x|y|frame|?|?`.
   * Fields 12-14 and 18-19 are unidentified, so member data is not reported.
   */
  protected override parsePlayer(str: string): Record<string, unknown> {
    const player = parsePlayerString(str);
    const p = player._raw_parts as string[];
    return {
      ...player,
      x: Number(p[15]) || 0,
      y: Number(p[16]) || 0,
      frame: Number(p[17]) || 0,
      member: undefined,
      memberDays: undefined,
      avatar: undefined,
    };
  }

  /** `lp` carries no inventory here (`args[5]` is a number); items arrive in `gi`. */
  protected override translatePacket(
    handler: string,
    args: string[],
  ): AdapterMessage | null {
    const message = super.translatePacket(handler, args);
    if (handler === "lp" && message) message.args.inventory = [];
    return message;
  }

  /** The client joins igloo `ownerId + 1000` with no coordinates. */
  protected override buildPacket(
    action: string,
    args: Record<string, unknown>,
  ): string | null {
    if (action === "join_igloo") {
      return buildXtSend("j#jp", "-1", Number(args.igloo) + 1000);
    }
    return super.buildPacket(action, args);
  }

  protected override joinLanguageFor(serverName: string): string {
    return this.worldFor(serverName)?.locale ?? DEFAULT_LOCALE;
  }

  protected override async loadServers(
    locale?: string,
  ): Promise<Map<number, ServersXmlEntry>> {
    const wanted = locale ?? DEFAULT_LOCALE;
    return new Map(
      WORLDS.filter((w) => w.locale === wanted).map((w) => [w.id, w.entry]),
    );
  }

  /** Searches every locale, since one world ID has a name per language. */
  protected override async findServer(
    serverName: string,
  ): Promise<ServersXmlEntry> {
    const world = this.worldFor(serverName);
    if (world) return world.entry;
    throw new ClientOperationError({
      category: "transport_error",
      phase: "transport_connecting",
      retryable: false,
      message: `${this.id}: unknown server "${serverName}"`,
    });
  }

  protected override async resolveGameUrl(serverName: string): Promise<string> {
    await this.findServer(serverName);
    return GAME_URL;
  }

  private worldFor(serverName: string) {
    const wanted = serverName.trim().toLowerCase();
    return WORLDS.find((w) => w.entry.name.toLowerCase() === wanted);
  }
}
