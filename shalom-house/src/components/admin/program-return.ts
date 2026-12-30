export function withProgramReturn(href: string, returnTo?: string) {
  if (!returnTo || returnTo === "/admin/programs") return href;
  const [path, hash] = href.split("#", 2);
  return path + (path.includes("?") ? "&" : "?") + new URLSearchParams({ returnTo }) + (hash ? "#" + hash : "");
}
