import type { AddressInfo } from "node:net";
import { afterEach, beforeEach } from "vitest";
import { type WebSocket, WebSocketServer } from "ws";
import { AntiquepenguinAdapter } from "../../src/adapters/antiquepenguin-adapter.js";

export const PLAYER = "101|testbot|0|2|413|0|0|0|0|0|0|0|0|0|1|300|250|1|1|30";

export type Received = { path: string; frames: string[] };

/** Live state of the fake WebSocket Houdini server for the current test. */
export const env = {
  host: "",
  received: [] as Received[],
  /** Game (/play/) connections, in connection order. */
  gameSockets: [] as WebSocket[],
  /** When set, only this verChk version is accepted, like Antique Penguin (153). */
  requiredVersion: null as string | null,
  /** 1-based game connection that gets js but no initial state, then stops reading. */
  stallConnection: 0,
};
let server: WebSocketServer;

/** Antique Penguin adapter pointed at the fake server. */
export class TestAntiquepenguinAdapter extends AntiquepenguinAdapter {
  protected override readonly loginUrl: string = `${env.host}/login/`;

  protected override async resolveGameUrl(serverName: string): Promise<string> {
    await super.resolveGameUrl(serverName);
    return `${env.host}/play/`;
  }
}

/** Stops the server reading so the client's close handshake stays pending. */
export function pauseReading(socket: WebSocket): void {
  (socket as unknown as { _socket: { pause(): void } })._socket.pause();
}

/** Resumes a paused socket so a pending close handshake completes. */
export function resumeReading(socket: WebSocket): void {
  (socket as unknown as { _socket: { resume(): void } })._socket.resume();
}

function versionAccepted(frame: string): boolean {
  return (
    env.requiredVersion === null || frame.includes(`v="${env.requiredVersion}"`)
  );
}

/** Minimal Houdini server: SFS handshake, then login (l) or world auth (l -> js). */
function handle(socket: WebSocket, path: string): void {
  const rec: Received = { path, frames: [] };
  env.received.push(rec);
  const n = path === "/play/" ? env.gameSockets.push(socket) : 0;
  const send = (s: string) => socket.send(`${s}\0`);
  socket.on("message", (data) => {
    const frame = data.toString().replace(/\0$/, "");
    rec.frames.push(frame);
    switch (true) {
      case frame.includes('action="verChk"'):
        send(
          versionAccepted(frame)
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
      case frame.includes("%j#js%") && n === env.stallConnection:
        send("%xt%js%-1%0%0%0%0%");
        pauseReading(socket);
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

/** Starts the fake server around each test. */
export function useFakeHoudiniWs(options: { requiredVersion?: string } = {}) {
  beforeEach(async () => {
    env.received.length = 0;
    env.gameSockets = [];
    env.stallConnection = 0;
    env.requiredVersion = options.requiredVersion ?? null;
    server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    server.on("connection", (socket, req) => handle(socket, req.url ?? ""));
    await new Promise<void>((resolve) => server.once("listening", resolve));
    env.host = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    for (const socket of env.gameSockets) socket.terminate();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
}
