import { HoudiniAdapter } from "./houdini-adapter.js";
import { fetchServersXml, type ServersXmlEntry } from "./houdini-servers.js";

const HOST = "wss://server.cpzero.net";
const SERVERS_XML_URL = "https://play.cpzero.net/servers.xml";

/** CPZero: Houdini/AS2 over WebSockets; world sockets are at `/<server_name>`. */
export class CpzeroAdapter extends HoudiniAdapter {
  readonly id: string = "CPZero";
  protected readonly loginUrl: string = `${HOST}/login`;

  protected async loadServers(
    locale?: string,
  ): Promise<Map<number, ServersXmlEntry>> {
    return fetchServersXml(this.fetch, SERVERS_XML_URL, locale);
  }

  protected async resolveGameUrl(serverName: string): Promise<string> {
    return `${HOST}/${serverName.toLowerCase().replace(/\s+/g, "_")}`;
  }
}
