import { createHash } from "node:crypto";

export const LOGIN_ZONE = "w1";

/**
 * Parse a classic Club Penguin XT packet.
 * Format: `%xt%{handler}%{roomId}%{arg1}%{arg2}%...%\0`
 */
export function parseXt(
  raw: string,
): { handler: string; roomId: string; args: string[] } | null {
  const trimmed = raw.replace(/\0+$/, "");
  if (!trimmed.startsWith("%xt%")) return null;
  const parts = trimmed.split("%");
  // parts[0] = "", parts[1] = "xt", parts[2] = handler, parts[3] = roomId, rest = args
  if (parts.length < 4) return null;
  return {
    handler: parts[2],
    roomId: parts[3],
    args: parts.slice(4),
  };
}

/**
 * Parse a pipe-delimited player string from Houdini.
 * Format: id|nickname|approval|color|head|face|neck|body|hand|feet|flag|photo|x|y|frame|member|memberDays|avatar|penguinState|partyState|puffleState
 */
export function parsePlayerString(str: string): Record<string, unknown> {
  const p = str.split("|");
  return {
    id: Number(p[0]),
    nickname: p[1] ?? "",
    approval: Number(p[2]) || 0,
    color: Number(p[3]) || 0,
    head: Number(p[4]) || 0,
    face: Number(p[5]) || 0,
    neck: Number(p[6]) || 0,
    body: Number(p[7]) || 0,
    hand: Number(p[8]) || 0,
    feet: Number(p[9]) || 0,
    flag: Number(p[10]) || 0,
    photo: Number(p[11]) || 0,
    x: Number(p[12]) || 0,
    y: Number(p[13]) || 0,
    frame: Number(p[14]) || 0,
    member: Number(p[15]) || 0,
    memberDays: Number(p[16]) || 0,
    avatar: Number(p[17]) || 0,
    _raw_parts: p,
  };
}

/**
 * Parse world populations from the login response.
 * Format: "3100,0|3101,0|3103,7|3102,0|3104,7" → [{id, population}, ...]
 */
export function parseWorldPopulations(
  raw: string,
): { id: number; population: number }[] {
  if (!raw) return [];
  return raw
    .split("|")
    .filter(Boolean)
    .map((entry) => {
      const [id, pop] = entry.split(",");
      return { id: Number(id), population: Number(pop) || 0 };
    });
}

/** Fields the adapter keeps from the login server's `l` reply. */
export type LoginReply = {
  playerId: number;
  loginKey: string;
  confirmationHash: string;
  /** Sent as the world login `nick` when set; otherwise the username is sent. */
  rawLoginData: string;
  worlds: { id: number; population: number }[];
};

/**
 * The subset of the `ws` WebSocket API the Houdini adapters use, so a subclass can
 * swap in another NUL-framed transport (see TcpFrameSocket).
 */
export type GameSocket = {
  readonly readyState: number;
  send(data: string): void;
  close(): void;
  on(event: "open", listener: () => void): unknown;
  on(event: "message", listener: (data: Buffer) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
  on(event: "close", listener: (code: number, reason: Buffer) => void): unknown;
  removeAllListeners(event?: string): unknown;
};

export function buildVersionCheck(version: number): string {
  return `<msg t="sys"><body action="verChk" r="0"><ver v="${version}" /></body></msg>\0`;
}
export const SFS_RNDK_REQUEST =
  '<msg t="sys"><body action="rndK" r="-1"></body></msg>\0';

/** Build a SmartFoxServer login request. */
export function buildSfsLogin(
  username: string,
  loginHash: string,
  zone: string,
): string {
  return `<msg t="sys"><body action="login" r="0"><login z="${zone}"><nick><![CDATA[${username}]]></nick><pword><![CDATA[${loginHash}]]></pword></login></body></msg>\0`;
}

/** Build an XT send packet: %xt%s%{handler}%{roomId}%{args}%\0 */
export function buildXtSend(
  handler: string,
  roomId: string,
  ...args: (string | number)[]
): string {
  return `%xt%s%${handler}%${roomId}%${args.join("%")}%\0`;
}

export const XML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/**
 * The `rndK` key from a SmartFox response, XML-unescaped. Keys containing `&`
 * arrive as `&amp;` and must be hashed in their decoded form.
 */
export function parseRandomKey(raw: string): string | undefined {
  const key = raw.match(/<k>([^<]+)<\/k>/)?.[1];
  return key?.replace(
    /&(amp|lt|gt|quot|apos);/g,
    (_, name: string) => XML_ENTITIES[name],
  );
}

export const HOUDINI_STATIC_KEY = "Y(02.>'H}t\":E1";

export function md5Hex(input: string): string {
  return createHash("md5").update(input).digest("hex");
}

/** Swap the two 16-char halves of a 32-char hex string, optionally MD5-ing first. */
export function encryptPassword(password: string, digest = true): string {
  const hash = digest ? md5Hex(password) : password;
  return hash.slice(16, 32) + hash.slice(0, 16);
}

/**
 * Standard Houdini login hash.
 * 1. MD5(plaintext).toUpperCase()
 * 2. swapHalves(result) + rndk + staticKey
 * 3. MD5 + swapHalves
 */
export function hashPassword(password: string, randomKey: string): string {
  const preHash = md5Hex(password).toUpperCase();
  let key = encryptPassword(preHash, false);
  key += randomKey;
  key += HOUDINI_STATIC_KEY;
  return encryptPassword(key);
}

export function errorCodeToMessage(code: number): string {
  switch (code) {
    case 100:
      return "Username does not exist";
    case 101:
      return "Incorrect password";
    case 103:
      return "Server full";
    case 150:
      return "Name approval needed";
    case 200:
      return "Account banned";
    case 601:
      return "Invalid login - already logged in";
    case 602:
      return "Invalid login - too many attempts";
    case 603:
      return "Connection limit exceeded";
    default:
      return `Login error: ${code}`;
  }
}
