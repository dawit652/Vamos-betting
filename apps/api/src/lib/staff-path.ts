/** Whether a request URL belongs to the staff API (/admin/*), which has its own sessions. */
export function isStaffPath(url: string): boolean {
  return url === '/admin' || url.startsWith('/admin/') || url.startsWith('/admin?');
}

/** Whether a request URL belongs to the shop app's API (/shop/*), which has its own sessions. */
export function isShopPath(url: string): boolean {
  return url === '/shop' || url.startsWith('/shop/') || url.startsWith('/shop?');
}

/** Whether a request URL belongs to the AI agent MCP (/agent/*), which takes agent keys only. */
export function isAgentPath(url: string): boolean {
  return url === '/agent' || url.startsWith('/agent/') || url.startsWith('/agent?');
}
