/**
 * What the Claude desktop app is told to reach VOID, as an entry of "mcpServers" in its config file. The app
 * starts a small bridge (mcp-remote) that talks to VOID's address. The token is handed over beside the
 * arguments, not among them: on Windows an argument with a space in it is cut in two on the way.
 */
export function appEntry(address: string, token: string, windows: boolean): string {
  const local = /^https:|^http:\/\/(localhost|127\.0\.0\.1)(:|\/)/.test(address)
  const args = [...(windows ? ['/c'] : []), 'npx', '-y', 'mcp-remote', address, '--header', 'Authorization:${VOID_TOKEN}', ...(local ? [] : ['--allow-http'])]
  const command = windows ? 'cmd' : args.shift()!
  // Laid out by hand, one line for each of the three parts: the arguments are many and short.
  return `"void": {\n  "command": ${JSON.stringify(command)},\n  "args": [${args.map((arg) => JSON.stringify(arg)).join(', ')}],\n  "env": { "VOID_TOKEN": ${JSON.stringify(`Bearer ${token}`)} }\n}`
}

/** The same for Claude Code, as the command that adds VOID for every project. */
export function codeCommand(address: string, token: string): string {
  return `claude mcp add --transport http void ${address} --scope user --header "Authorization: Bearer ${token}"`
}
