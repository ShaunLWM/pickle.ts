import type { ProxyFetch } from "../proxy.js";

export type ServersXmlEntry = { name: string; address?: string; port?: number };

/** Bounds the servers.xml request, which runs before the login and connect timers start. */
export const SERVERS_XML_TIMEOUT_MS = 10_000;

/** servers.xml body, or "" when the request fails, times out or is not 2xx. */
export async function fetchServersXmlText(
  fetch: ProxyFetch,
  url: string,
): Promise<string> {
  try {
    const resp = await fetch(url, {
      signal: AbortSignal.timeout(SERVERS_XML_TIMEOUT_MS),
    });
    return resp.ok ? await resp.text() : "";
  } catch {
    return "";
  }
}

/**
 * Fetch server ID → { name, port } mapping from servers.xml.
 * When `locale` is set, only returns servers under that `<language>` block.
 */
export async function fetchServersXml(
  fetch: ProxyFetch,
  url: string,
  locale?: string,
): Promise<Map<number, ServersXmlEntry>> {
  return parseServersXml(await fetchServersXmlText(fetch, url), locale);
}

/** Server ID → { name, address, port } from a servers.xml body; empty when it has none. */
export function parseServersXml(
  xml: string,
  locale?: string,
): Map<number, ServersXmlEntry> {
  const map = new Map<number, ServersXmlEntry>();
  const safeLocale =
    locale && /^[a-z]{2,5}$/i.test(locale) ? locale : undefined;
  const source = safeLocale
    ? (xml.match(
        new RegExp(
          `<language\\s+locale="${safeLocale}">([\\s\\S]*?)</language>`,
        ),
      )?.[1] ?? "")
    : xml;
  for (const m of source.matchAll(/<server\s([^>]+)>/g)) {
    const attrs = m[1];
    const id = attrs.match(/id="(\d+)"/)?.[1];
    const name = attrs.match(/name="([^"]+)"/)?.[1];
    const address = attrs.match(/address="([^"]+)"/)?.[1];
    const port = attrs.match(/port="(\d+)"/)?.[1];
    if (id && name)
      map.set(Number(id), {
        name,
        address,
        port: port ? Number(port) : undefined,
      });
  }
  return map;
}
