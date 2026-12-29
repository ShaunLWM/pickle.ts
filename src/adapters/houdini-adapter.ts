import type { Socket } from "socket.io-client";
import WebSocket from "ws";
import { ClientOperationError } from "../errors.js";
import {
  type ClientOperationOptions,
  DEFAULT_CLIENT_CONNECTION_TIMEOUTS,
} from "../lifecycle.js";
import type {
  LoginOptions,
  LoginResult,
  ServerInfo,
  TokenLoginOptions,
} from "../types/adapter-types.js";
import type { PlayerData, RoomUser } from "../types/player-types.js";
import { BaseAdapter, type ConnectOptions } from "./base-adapter.js";
import {
  type AdapterMessage,
  buildXtFromAction,
  translateXtToAdapterMessage,
} from "./houdini-packets.js";
import {
  buildSfsLogin,
  buildVersionCheck,
  encryptPassword,
  errorCodeToMessage,
  type GameSocket,
  hashPassword,
  LOGIN_ZONE,
  type LoginReply,
  parsePlayerString,
  parseRandomKey,
  parseWorldPopulations,
  parseXt,
  SFS_RNDK_REQUEST,
} from "./houdini-protocol.js";
import type { ServersXmlEntry } from "./houdini-servers.js";

/**
 * Houdini (AS2 Club Penguin) client over NUL-framed sockets: SmartFox `verChk` / `rndK` /
 * `login` on the login server, then the same handshake plus `j#js` on a world.
 * Subclasses supply endpoints and the world list.
 */
export abstract class HoudiniAdapter extends BaseAdapter {
  protected abstract readonly loginUrl: string;
  /** Language sent in `j#js`. */
  protected readonly joinLanguage: string = "en";
  /** SmartFox `verChk` version; Houdini answers `apiKO` to any other. */
  protected readonly sfsVersion: number = 253;
  private ws: GameSocket | null = null;
  private loginKey = "";
  private confirmationHash = "";
  private rawLoginData = "";
  private playerId = 0;

  async login(
    options: LoginOptions | TokenLoginOptions,
    operationOptions?: ClientOperationOptions,
  ): Promise<LoginResult> {
    this.resetLoginState();

    if ("token" in options) {
      throw new ClientOperationError({
        category: "unsupported_operation",
        phase: "transport_connecting",
        retryable: false,
        message: `${this.id} does not support token login`,
      });
    }

    type RawLoginData = LoginReply & { username: string };

    const loginUrl = await this.resolveLoginUrl();
    const raw = await new Promise<RawLoginData>((resolve, reject) => {
      let settled = false;
      let randomKey = "";

      const timeout = setTimeout(() => {
        fail(
          new ClientOperationError({
            category: "login_timeout",
            phase: "transport_connecting",
            retryable: true,
            message: "Login timed out",
          }),
        );
      }, operationOptions?.timeoutMs ??
        DEFAULT_CLIENT_CONNECTION_TIMEOUTS.loginMs);

      const ws = this.createSocket(loginUrl);

      const cleanup = (): void => {
        clearTimeout(timeout);
        operationOptions?.signal?.removeEventListener("abort", onAbort);
      };

      const fail = (error: ClientOperationError): void => {
        if (settled) return;
        settled = true;
        cleanup();
        ws.close();
        reject(error);
      };

      const succeed = (value: RawLoginData): void => {
        if (settled) return;
        settled = true;
        cleanup();
        ws.close();
        resolve(value);
      };

      ws.on("open", () => {
        ws.send(buildVersionCheck(this.sfsVersion));
      });

      ws.on("message", (data: Buffer) => {
        const messages = data.toString("utf-8").split("\0").filter(Boolean);

        for (const raw of messages) {
          // SmartFoxServer XML messages
          if (raw.includes('action="apiOK"')) {
            ws.send(SFS_RNDK_REQUEST);
            continue;
          }

          if (raw.includes('action="rndK"')) {
            const key = parseRandomKey(raw);
            if (key) {
              randomKey = key;
              const loginHash = hashPassword(options.password, randomKey);
              ws.send(buildSfsLogin(options.username, loginHash, LOGIN_ZONE));
            }
            continue;
          }

          // XT login response
          const xt = parseXt(raw);
          if (!xt) continue;

          switch (xt.handler) {
            case "l": {
              const reply = this.parseLoginReply(xt.args);
              this.loginKey = reply.loginKey;
              this.confirmationHash = reply.confirmationHash;
              this.rawLoginData = reply.rawLoginData;
              this.playerId = reply.playerId;
              succeed({ ...reply, username: options.username });
              break;
            }
            case "e": {
              const errorCode = Number(xt.args[0]);
              const message = errorCodeToMessage(errorCode);
              this.loginMessage = message;

              let category:
                | "invalid_credentials"
                | "account_banned"
                | "login_rejected";
              switch (true) {
                case errorCode === 100 || errorCode === 101:
                  category = "invalid_credentials";
                  break;
                case errorCode === 200:
                  category = "account_banned";
                  this.loginStatus = "banned";
                  break;
                default:
                  category = "login_rejected";
              }

              fail(
                new ClientOperationError({
                  category,
                  phase: "transport_connecting",
                  retryable: false,
                  message,
                }),
              );
              break;
            }
          }
        }
      });

      ws.on("error", (cause: Error) => {
        fail(
          new ClientOperationError({
            category: "transport_error",
            phase: "transport_connecting",
            retryable: true,
            message: `Login connection failed: ${cause.message}`,
            cause,
          }),
        );
      });

      ws.on("close", () => {
        fail(
          new ClientOperationError({
            category: "transport_error",
            phase: "transport_connecting",
            retryable: true,
            message: "Login connection closed unexpectedly",
          }),
        );
      });

      const onAbort = (): void => {
        fail(
          new ClientOperationError({
            category: "aborted",
            phase: "transport_connecting",
            retryable: true,
            message: "Login cancelled",
          }),
        );
      };

      if (operationOptions?.signal?.aborted) {
        onAbort();
        return;
      }

      operationOptions?.signal?.addEventListener("abort", onAbort, {
        once: true,
      });
    });

    // Resolve world IDs to names via servers.xml, optionally filtered by locale
    const language = options.language;
    const nameMap = await this.loadServers(language);
    const filtered = language
      ? raw.worlds.filter((w) => nameMap.has(w.id))
      : raw.worlds;
    const servers: ServerInfo[] = filtered.map((w) => ({
      name: nameMap.get(w.id)?.name ?? `Server ${w.id}`,
      // Houdini bar levels (0-7); min 1 so listed servers always show at least 1 bar
      population: Math.max(1, w.population),
    }));

    return {
      servers,
      key: raw.loginKey,
      username: raw.username,
      moderator: false,
      buddyWorlds: [],
    };
  }

  /**
   * Vanilla reply: args = [rawLoginData, confirmationHash, "", worldPopulations, buddyPresence, email],
   * where rawLoginData = "id|id|username|loginKey|houdini|approval|rejection".
   */
  protected parseLoginReply(args: string[]): LoginReply {
    const rawLoginData = args[0] ?? "";
    const loginDataParts = rawLoginData.split("|");
    return {
      playerId: Number(loginDataParts[0]),
      loginKey: loginDataParts[3] ?? "",
      confirmationHash: args[1] ?? "",
      rawLoginData,
      worlds: parseWorldPopulations(args[3] ?? ""),
    };
  }

  /** Parses a player string from `lp`, `jr` and `ap`. */
  protected parsePlayer(str: string): Record<string, unknown> {
    return parsePlayerString(str);
  }

  /** XT packet → adapter message. */
  protected translatePacket(
    handler: string,
    args: string[],
  ): AdapterMessage | null {
    return translateXtToAdapterMessage(handler, args, (str) =>
      this.parsePlayer(str),
    );
  }

  /** Adapter action → XT packet, or null when the action has no packet. */
  protected buildPacket(
    action: string,
    args: Record<string, unknown>,
  ): string | null {
    return buildXtFromAction(action, args, this.playerId);
  }

  /** Language sent in `j#js` when joining `serverName`. */
  protected joinLanguageFor(_serverName: string): string {
    return this.joinLanguage;
  }

  /** World ID → display name and endpoint, optionally limited to one locale. Empty when unreachable. */
  protected abstract loadServers(
    locale?: string,
  ): Promise<Map<number, ServersXmlEntry>>;

  /** Opens the NUL-framed connection used for both login and game servers. */
  protected createSocket(url: string): GameSocket {
    return new WebSocket(url, this.webSocketOptions(url));
  }

  /** Login server URL; subclasses may look it up instead of using `loginUrl`. */
  protected async resolveLoginUrl(): Promise<string> {
    return this.loginUrl;
  }

  /**
   * Finds a world in servers.xml by display name (case-insensitive). An empty list
   * means servers.xml was unreachable, which is retryable; an unknown name is not.
   */
  protected async findServer(serverName: string): Promise<ServersXmlEntry> {
    const servers = await this.loadServers();
    const wanted = serverName.trim().toLowerCase();
    const entry = [...servers.values()].find(
      (s) => s.name.toLowerCase() === wanted,
    );
    if (entry) return entry;
    const listUnavailable = servers.size === 0;
    throw new ClientOperationError({
      category: "transport_error",
      phase: "transport_connecting",
      retryable: listUnavailable,
      message: listUnavailable
        ? `${this.id}: server list unavailable`
        : `${this.id}: unknown server "${serverName}"`,
    });
  }

  /** Map a display server name to its game WebSocket URL. */
  protected abstract resolveGameUrl(serverName: string): Promise<string>;

  async connect(
    serverName: string,
    loginResult: LoginResult,
    options?: ConnectOptions,
  ): Promise<Socket> {
    this.reportLifecycle(options, "transport_connecting");
    const url = await this.resolveGameUrl(serverName);
    if (options?.signal?.aborted) {
      throw new ClientOperationError({
        category: "aborted",
        phase: "transport_connecting",
        retryable: true,
        message: "Game connection cancelled",
      });
    }
    const joinLanguage = this.joinLanguageFor(serverName);
    const timeouts = this.connectionTimeouts(options);

    this.ws?.close();
    const ws = this.createSocket(url);
    this.ws = ws;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let randomKey = "";
      let activePhase:
        | "transport_connecting"
        | "authenticating"
        | "joining_session" = "transport_connecting";

      const cleanup = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        options?.signal?.removeEventListener("abort", onAbort);
      };

      const fail = (error: ClientOperationError): void => {
        if (settled) return;
        settled = true;
        cleanup();
        ws.close();
        if (this.ws === ws) this.ws = null;
        reject(error);
      };

      const succeed = (): void => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve();
      };

      const startTimer = (
        timeoutMs: number,
        category: "transport_error" | "auth_timeout",
        phase: "transport_connecting" | "authenticating",
        message: string,
      ): void => {
        if (timer !== undefined) clearTimeout(timer);
        timer = setTimeout(() => {
          fail(
            new ClientOperationError({
              category,
              phase,
              retryable: true,
              message,
            }),
          );
        }, timeoutMs);
      };

      const handleGameMessage = (raw: string): void => {
        const xt = parseXt(raw);
        if (!xt) return;

        // Translate XT packets to adapter messages for the client
        const translated = this.translatePacket(xt.handler, xt.args);
        if (translated) {
          // Filter out internal auth messages
          if (
            translated.action === "game_auth" ||
            translated.action === "wait_queue_update"
          ) {
            return;
          }
          options?.onMessage?.(translated);
        }
      };

      ws.on("open", () => {
        ws.send(buildVersionCheck(this.sfsVersion));
      });

      ws.on("message", (data: Buffer) => {
        const messages = data.toString("utf-8").split("\0").filter(Boolean);

        for (const raw of messages) {
          // SmartFox handshake phase
          if (raw.includes('action="apiOK"')) {
            ws.send(SFS_RNDK_REQUEST);
            continue;
          }

          if (raw.includes('action="rndK"')) {
            const key = parseRandomKey(raw);
            if (key) {
              randomKey = key;
              activePhase = "authenticating";
              this.reportLifecycle(options, "authenticating");
              startTimer(
                timeouts.authenticationMs,
                "auth_timeout",
                "authenticating",
                "Game authentication timed out",
              );
              // World auth: encryptPassword(loginKey + rndk) + loginKey + "#" + confirmationHash
              const authHash =
                encryptPassword(this.loginKey + randomKey) + this.loginKey;
              const pword = this.confirmationHash
                ? `${authHash}#${this.confirmationHash}`
                : authHash;
              ws.send(
                buildSfsLogin(
                  this.rawLoginData || loginResult.username,
                  pword,
                  LOGIN_ZONE,
                ),
              );
            }
            continue;
          }

          // XT packets
          const xt = parseXt(raw);
          if (!xt) continue;

          switch (xt.handler) {
            case "l": {
              // Game auth success - send join server with penguin ID and login key
              this.reportLifecycle(options, "joining_session");
              ws.send(
                `%xt%s%j#js%-1%${this.playerId}%${this.loginKey}%${joinLanguage}%\0`,
              );
              // Don't resolve yet - wait for js (join server response)
              break;
            }
            case "js": {
              // Join server success - now we're in, resolve and start forwarding
              // Remove the one-time message handler and install persistent forwarding
              ws.removeAllListeners("message");
              ws.removeAllListeners("error");
              ws.on("message", (msgData: Buffer) => {
                const msgs = msgData
                  .toString("utf-8")
                  .split("\0")
                  .filter(Boolean);
                for (const msg of msgs) {
                  handleGameMessage(msg);
                }
              });
              ws.on("error", () => {
                // Prevent unhandled error event crash; close handler fires next
              });
              ws.on("close", (code: number, reason: Buffer) => {
                options?.onDisconnect?.(
                  reason.toString("utf-8") || `WS closed (${code})`,
                );
              });
              succeed();
              break;
            }
            case "e": {
              const errorCode = Number(xt.args[0]);
              fail(
                new ClientOperationError({
                  category: "auth_failed",
                  phase: "authenticating",
                  retryable: true,
                  message: `Game authentication failed: error ${errorCode}`,
                }),
              );
              break;
            }
            default: {
              // Forward any early game messages (lp, jr, etc. can arrive before js completes)
              handleGameMessage(raw);
              break;
            }
          }
        }
      });

      ws.on("error", (cause: Error) => {
        fail(
          new ClientOperationError({
            category: "transport_error",
            phase: "transport_connecting",
            retryable: true,
            message: `Game connection failed: ${cause.message}`,
            cause,
          }),
        );
      });

      ws.on("close", () => {
        fail(
          new ClientOperationError({
            category: "transport_error",
            phase: activePhase,
            retryable: true,
            message: "Disconnected before game authentication",
          }),
        );
      });

      const onAbort = (): void => {
        fail(
          new ClientOperationError({
            category: "aborted",
            phase: activePhase,
            retryable: true,
            message: "Game connection cancelled",
          }),
        );
      };

      if (options?.signal?.aborted) {
        onAbort();
        return;
      }

      options?.signal?.addEventListener("abort", onAbort, { once: true });
      startTimer(
        timeouts.transportMs,
        "transport_error",
        "transport_connecting",
        "Game transport connection timed out",
      );
    });

    // Return a fake Socket to satisfy the type - the Client never uses it directly
    return ws as unknown as Socket;
  }

  send(action: string, args: Record<string, unknown>): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("Not connected");
    }
    // Map adapter action names back to XT protocol
    const xt = this.buildPacket(action, args);
    if (xt) {
      this.ws.send(xt);
    }
  }

  disconnect(): void {
    this.ws?.close();
    this.ws = null;
    this.socket = null;
  }

  override normalizeUser(raw: Record<string, unknown>): RoomUser {
    return {
      ...this.extractAppearance(raw),
      id: raw.id as number,
      username: raw.nickname as string,
      displayName: raw.nickname as string,
      x: (raw.x as number) ?? 0,
      y: (raw.y as number) ?? 0,
      frame: (raw.frame as number) ?? 0,
      meta: {
        member: raw.member,
        approval: raw.approval,
      },
      _raw: raw,
    };
  }

  override normalizePlayer(raw: Record<string, unknown>): PlayerData {
    const user = raw.user as Record<string, unknown>;
    const normalized = this.normalizeUser(user);
    return {
      ...normalized,
      _raw: raw,
      coins: (raw.coins as number) ?? 0,
      rank: (raw.rank as number) ?? 0,
      inventory: (raw.inventory as number[]) ?? [],
      buddies: (raw.buddies as PlayerData["buddies"]) ?? [],
      buddyRequests: (raw.buddyRequests as number[]) ?? [],
      ignores: (raw.ignores as number[]) ?? [],
      furniture: (raw.furniture as unknown[]) ?? [],
      flooring: [],
      igloos: (raw.igloos as unknown[]) ?? [],
    };
  }

  override sendMessage(message: string): void {
    this.send("send_message", { message });
  }

  override sendEmote(emote: number): void {
    this.send("send_emote", { emote });
  }

  override sendSafe(safe: number): void {
    this.send("send_safe", { safe });
  }

  override walk(x: number, y: number): void {
    this.send("send_position", { x, y });
  }

  override sendFrame(frame: number): void {
    this.send("send_frame", { frame });
  }

  override snowball(x: number, y: number): void {
    this.send("snowball", { x, y });
  }

  override joinRoom(room: number, x?: number, y?: number): void {
    this.send("join_room", { room, x: x ?? 0, y: y ?? 0 });
  }

  override addItem(item: number): void {
    this.send("add_item", { item });
  }

  override equipColor(item: number): void {
    this.send("update_color", { item });
  }

  override equipHead(item: number): void {
    this.send("update_head", { item });
  }

  override equipFace(item: number): void {
    this.send("update_face", { item });
  }

  override equipNeck(item: number): void {
    this.send("update_neck", { item });
  }

  override equipBody(item: number): void {
    this.send("update_body", { item });
  }

  override equipHand(item: number): void {
    this.send("update_hand", { item });
  }

  override equipFeet(item: number): void {
    this.send("update_feet", { item });
  }

  override equipFlag(item: number): void {
    this.send("update_flag", { item });
  }

  override equipPhoto(item: number): void {
    this.send("update_photo", { item });
  }

  override buddyRequest(id: number): void {
    this.send("buddy_request", { id });
  }

  override buddyAccept(id: number): void {
    this.send("buddy_accept", { id });
  }

  override addIgnore(id: number): void {
    this.send("ignore_add", { id });
  }

  override removeIgnore(id: number): void {
    this.send("ignore_remove", { id });
  }

  override joinIgloo(igloo: number, x?: number, y?: number): void {
    this.send("join_igloo", { igloo, x: x ?? 0, y: y ?? 0 });
  }

  override gameOver(coins: number): void {
    this.send("game_over", { coins });
  }
}
