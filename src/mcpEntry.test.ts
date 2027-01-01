import assert from 'node:assert/strict'
import { test } from 'node:test'
import { appEntry, codeCommand } from './mcpEntry.ts'

test('the entry for the Claude app keeps the token out of the arguments, and allows plain http only where it must', () => {
  const entry = (address: string, windows: boolean) => JSON.parse(`{${appEntry(address, 'tok', windows)}}`).void as { command: string; args: string[]; env: Record<string, string> }
  assert.deepEqual(entry('https://void.example/mcp', true), {
    command: 'cmd',
    args: ['/c', 'npx', '-y', 'mcp-remote', 'https://void.example/mcp', '--header', 'Authorization:${VOID_TOKEN}'],
    env: { VOID_TOKEN: 'Bearer tok' },
  })
  assert.deepEqual(entry('http://192.168.1.200:8080/mcp', false), {
    command: 'npx',
    args: ['-y', 'mcp-remote', 'http://192.168.1.200:8080/mcp', '--header', 'Authorization:${VOID_TOKEN}', '--allow-http'],
    env: { VOID_TOKEN: 'Bearer tok' },
  })
  assert.equal(entry('http://localhost:8080/mcp', false).args.includes('--allow-http'), false)
  assert.equal(codeCommand('https://void.example/mcp', 'tok'), 'claude mcp add --transport http void https://void.example/mcp --scope user --header "Authorization: Bearer tok"')
})
