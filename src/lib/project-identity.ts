/** Normalize public website addresses while keeping ordinary client names intact. */
export function projectDomain(value: string): string | undefined {
  const input = value.trim();
  if (!input) return undefined;
  const url = new URL(input.includes("://") ? input : `https://${input}`);
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    host.length > 253 ||
    !host.includes(".") ||
    /^\d+(\.\d+){3}$/.test(host) ||
    /\.(localhost|local|internal|test|invalid)$/.test(host) ||
    !host.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))
  )
    throw new Error("Enter a public website domain, like example.com.");
  return host;
}

export function projectIdentity(value: string): { name: string; domain?: string } {
  const input = value.trim();
  if (!input) throw new Error("Enter a project name or domain.");
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(input) || (!/\s/.test(input) && input.includes("."))) {
    const domain = projectDomain(input);
    if (!domain) throw new Error("Enter a public website domain.");
    return { name: domain.replace(/^www\./, ""), domain };
  }
  return { name: input };
}
