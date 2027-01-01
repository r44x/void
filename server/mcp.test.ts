import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { SyncResponse } from '../shared/protocol.ts'
import { plainText } from './mcp.ts'
import { exportTodos } from './records.ts'
import { testServer } from './testing.ts'

type Rpc = { result?: Record<string, unknown>; error?: { code: number; message: string; data?: Record<string, unknown> } }

/** A server with MCP turned on, and an assistant's side of it: `call` runs a tool and gives back what it said. */
async function setup(t: TestContext) {
  const server = testServer(t)
  const { app } = server
  const turn = async (on: boolean) =>
    (await (await app.request('/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on }) })).json()) as { on: boolean; token: string | null }
  const { token } = await turn(true)
  let next = 1
  const post = (message: unknown, headers: Record<string, string> = {}, bearer = token) =>
    app.request('/mcp', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}`, ...headers }, body: JSON.stringify(message) })
  const rpc = async (method: string, params?: unknown, headers?: Record<string, string>) => {
    const res = await post({ jsonrpc: '2.0', id: next++, method, params }, headers)
    return { status: res.status, ...((await res.json()) as Rpc) }
  }
  /** Runs a tool. Gives back what it answered, read as JSON, or its words when it refused. */
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const { result, error } = await rpc('tools/call', { name, arguments: args })
    assert.equal(error, undefined, error?.message)
    const said = (result!.content as { text: string }[])[0]!.text
    return result!.isError ? { problem: said } : (JSON.parse(said) as Record<string, any>)
  }
  return { ...server, token: token!, turn, post, rpc, call }
}

test('MCP is closed until it is turned on, and then opens only to its token', async (t) => {
  const { app } = testServer(t)
  const ask = (headers: Record<string, string> = {}, method = 'POST') =>
    app.request('/mcp', { method, headers: { 'content-type': 'application/json', ...headers }, ...(method === 'POST' ? { body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) } : {}) })
  const state = async () => (await (await app.request('/api/mcp')).json()) as { on: boolean; token: string | null }
  const turn = async (on: boolean) =>
    (await (await app.request('/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on }) })).json()) as { on: boolean; token: string | null }

  assert.deepEqual(await state(), { on: false, token: null })
  assert.equal((await ask({ authorization: 'Bearer anything' })).status, 404)

  const { token } = await turn(true)
  assert.match(token!, /^[\w-]{32}$/)
  assert.deepEqual(await state(), { on: true, token })
  const bearer = { authorization: `Bearer ${token}` }
  assert.equal((await ask(bearer)).status, 200)
  const refused = await ask()
  assert.equal(refused.status, 401)
  assert.equal(refused.headers.get('www-authenticate'), 'Bearer')
  assert.equal((await ask({ authorization: `Bearer ${token}x` })).status, 401)
  assert.equal((await ask({ authorization: `Basic ${token}` })).status, 401)
  // There is no stream to listen to and no session to end.
  assert.equal((await ask(bearer, 'GET')).status, 405)
  assert.equal((await ask(bearer, 'DELETE')).status, 405)
  // A page of another site is turned away even with the token.
  assert.equal((await ask({ ...bearer, origin: 'https://elsewhere.example', host: 'void.example' })).status, 403)
  assert.equal((await ask({ ...bearer, origin: 'https://void.example', host: 'void.example' })).status, 200)
  assert.equal((await ask({ ...bearer, 'sec-fetch-site': 'cross-site' })).status, 403)

  // Turning it on again makes a new token, and the old one no longer opens.
  const again = await turn(true)
  assert.notEqual(again.token, token)
  assert.equal((await ask(bearer)).status, 401)
  assert.equal((await ask({ authorization: `Bearer ${again.token}` })).status, 200)
  assert.deepEqual(await turn(false), { on: false, token: null })
  assert.equal((await ask({ authorization: `Bearer ${again.token}` })).status, 404)
})

test('the handshake of the older protocol: a version both sides speak, the tools, and nothing that deletes', async (t) => {
  const { rpc, post } = await setup(t)
  const hello = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })
  assert.equal(hello.result!.protocolVersion, '2025-06-18')
  assert.deepEqual(hello.result!.capabilities, { tools: {} })
  assert.deepEqual(hello.result!.serverInfo, { name: 'void', title: 'VOID', version: '9.9.9' })
  assert.match(String(hello.result!.instructions), /No tool deletes/)
  // A version this does not know is answered with the newest it speaks with a handshake.
  assert.equal((await rpc('initialize', { protocolVersion: '2031-01-01' })).result!.protocolVersion, '2025-11-25')

  const noted = await post({ jsonrpc: '2.0', method: 'notifications/initialized' })
  assert.equal(noted.status, 202)
  assert.equal(await noted.text(), '')
  assert.deepEqual((await rpc('ping')).result, {})

  const listed = (await rpc('tools/list')).result!
  const tools = listed.tools as { name: string; inputSchema: { type: string }; annotations: { readOnlyHint: boolean; destructiveHint: boolean } }[]
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['lists_read', 'list_create', 'list_update', 'tasks_add', 'task_update', 'catalog_read', 'catalog_entry_add', 'catalog_entry_update', 'catalog_rows_add', 'catalog_row_update', 'recipe_step_set', 'feeds_read', 'articles_read', 'article_read', 'articles_mark', 'vision_read'],
  )
  assert.ok(tools.every((tool) => tool.inputSchema.type === 'object' && tool.annotations.destructiveHint === false && !/delete|remove/.test(tool.name)))
  assert.deepEqual(tools.filter((tool) => tool.annotations.readOnlyHint).map((tool) => tool.name), ['lists_read', 'catalog_read', 'feeds_read', 'articles_read', 'article_read', 'vision_read'])
  assert.equal(listed.resultType, undefined)

  const unknown = await rpc('resources/list')
  assert.equal(unknown.status, 200)
  assert.equal(unknown.error!.code, -32601)
  assert.equal((await rpc('tools/call', { name: 'lists_delete' })).error!.code, -32602)
  const broken = await post('not a message')
  assert.equal(broken.status, 400)
  // Several messages in one request are answered together; the one that asks for nothing is left out.
  const both = await post([{ jsonrpc: '2.0', id: 'a', method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 'b', method: 'ping' }])
  assert.deepEqual(((await both.json()) as { id: string }[]).map((answer) => answer.id), ['a', 'b'])
})

test('the protocol without a handshake: each request says its version, in its body and in its headers', async (t) => {
  const { rpc } = await setup(t)
  const meta = (version = '2026-07-28') => ({ 'io.modelcontextprotocol/protocolVersion': version, 'io.modelcontextprotocol/clientCapabilities': {} })
  const headers = (method: string, more: Record<string, string> = {}) => ({ 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': method, ...more })
  const who = { 'io.modelcontextprotocol/serverInfo': { name: 'void', title: 'VOID', version: '9.9.9' } }

  const found = await rpc('server/discover', { _meta: meta() }, headers('server/discover'))
  assert.equal(found.status, 200)
  assert.deepEqual({ ...found.result, instructions: undefined }, {
    resultType: 'complete',
    supportedVersions: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'],
    capabilities: { tools: {} },
    instructions: undefined,
    ttlMs: 3_600_000,
    cacheScope: 'private',
    _meta: who,
  })

  const listed = (await rpc('tools/list', { _meta: meta() }, headers('tools/list'))).result!
  assert.equal(listed.resultType, 'complete')
  assert.equal(listed.cacheScope, 'private')
  assert.equal(typeof listed.ttlMs, 'number')
  assert.equal((listed.tools as unknown[]).length, 16)

  const called = await rpc('tools/call', { name: 'lists_read', arguments: {}, _meta: meta() }, headers('tools/call', { 'Mcp-Name': 'lists_read' }))
  assert.deepEqual(called.result, { resultType: 'complete', content: [{ type: 'text', text: '{"lists":[]}' }], isError: false, _meta: who })
  // What a tool refuses is a result like any other, marked as an error.
  const refused = await rpc('tools/call', { name: 'lists_read', arguments: { list: 'Nowhere' }, _meta: meta() }, headers('tools/call', { 'Mcp-Name': 'lists_read' }))
  assert.equal(refused.result!.isError, true)
  assert.equal(refused.result!.resultType, 'complete')

  const old = await rpc('tools/list', { _meta: meta('2027-05-05') }, headers('tools/list'))
  assert.equal(old.status, 400)
  assert.equal(old.error!.code, -32022)
  assert.deepEqual(old.error!.data, { supported: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'], requested: '2027-05-05' })
  // The headers must say what the body says.
  const wrongs: Record<string, string>[] = [{ 'Mcp-Method': 'tools/list' }, { 'MCP-Protocol-Version': '2025-11-25', 'Mcp-Method': 'tools/call', 'Mcp-Name': 'lists_read' }, headers('tools/call'), headers('tools/call', { 'Mcp-Name': 'tasks_add' })]
  for (const wrong of wrongs) {
    const mismatch = await rpc('tools/call', { name: 'lists_read', _meta: meta() }, wrong)
    assert.equal(mismatch.status, 400)
    assert.equal(mismatch.error!.code, -32020)
  }
  const bare = await rpc('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } }, headers('tools/list'))
  assert.deepEqual([bare.status, bare.error!.code], [400, -32602])
  const unknown = await rpc('prompts/list', { _meta: meta() }, headers('prompts/list'))
  assert.deepEqual([unknown.status, unknown.error!.code], [404, -32601])
})

test('lists: made, filled, changed and reordered through the tools, and a device sees it all', async (t) => {
  const { app, db, call } = await setup(t)
  const made = await call('list_create', { name: 'Groceries', lines: ['Milk', { text: 'Eggs', note: 'free range' }] })
  assert.equal(made.lines.length, 2)
  const added = await call('tasks_add', { list: 'groceries', tasks: [{ text: '  Bread  ' }, { text: 'Butter', done: true }] })
  assert.deepEqual(added.added.map((task: { text: string }) => task.text), ['Bread', 'Butter'])
  const ideas = await call('list_create', { name: 'Ideas', kind: 'notes' })

  const read = async (list?: string) => (await call('lists_read', list ? { list } : {})).lists as { id: string; name: string; kind: string; lines: { id: string; text: string; note?: string; done?: boolean }[] }[]
  assert.deepEqual((await read()).map((list) => [list.name, list.kind, list.lines.map((line) => line.text)]), [
    ['Groceries', 'tasks', ['Milk', 'Eggs', 'Bread', 'Butter']],
    ['Ideas', 'notes', []],
  ])
  const [milk, eggs, bread] = (await read(made.id))[0]!.lines
  assert.deepEqual([milk!.done, eggs!.note], [false, 'free range'])

  // Ticked, reworded, given a note, moved to the top; then its note taken away again.
  assert.deepEqual(await call('task_update', { id: bread!.id, done: true, text: 'Sourdough', note: 'from the market', index: 0 }), { id: bread!.id, text: 'Sourdough', done: true })
  await call('task_update', { id: eggs!.id, note: '' })
  assert.deepEqual((await read('Groceries'))[0]!.lines.map((line) => [line.text, line.done, line.note]), [
    ['Sourdough', true, 'from the market'],
    ['Milk', false, undefined],
    ['Eggs', false, undefined],
    ['Butter', true, undefined],
  ])
  // Moved to another list, where lines have no tick to show.
  await call('task_update', { id: milk!.id, list: 'Ideas' })
  assert.deepEqual((await read('Ideas'))[0]!.lines, [{ id: milk!.id, text: 'Milk' }])
  // A list renamed, turned into a checklist and moved before the other.
  await call('list_update', { list: ideas.id, name: 'Later', kind: 'tasks', index: 0 })
  assert.deepEqual((await read()).map((list) => [list.name, list.kind]), [['Later', 'tasks'], ['Groceries', 'tasks']])

  // The same records a device syncs: the export, which reads them, agrees.
  assert.deepEqual(exportTodos(db).lists, [
    { name: 'Later', tasks: [{ text: 'Milk', done: false }] },
    { name: 'Groceries', tasks: [{ text: 'Sourdough', done: true }, { text: 'Eggs', done: false }, { text: 'Butter', done: true }] },
  ])
  const synced = (await (await app.request('/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ v: 2, epoch: null, since: 0, ops: [] }) })).json()) as SyncResponse
  assert.equal(synced.records.filter((record) => record.collection === 'todos').length, 4)
  assert.ok(synced.records.every((record) => Object.values(record.stamps).every((stamp) => stamp.endsWith('-mcpserver'))))
})

test('a change through a tool wins over what a device with a fast clock wrote', async (t) => {
  const { app, call } = await setup(t)
  const { id } = await call('list_create', { name: 'Chores', lines: ['Sweep'] })
  const line = (await call('lists_read', { list: id })).lists[0].lines[0].id as string
  // A phone whose clock is a day ahead renames the task.
  const ahead = `${String(Date.now() + 86_400_000).padStart(13, '0')}-0000-phone`
  const sent = await app.request('/api/sync', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ v: 2, epoch: null, since: 0, ops: [{ collection: 'todos', id: line, ts: ahead, fields: { text: 'Sweep the yard' } }] }),
  })
  assert.equal(sent.status, 200)
  await call('task_update', { id: line, text: 'Sweep the hall' })
  assert.equal((await call('lists_read', { list: id })).lists[0].lines[0].text, 'Sweep the hall')
})

test('what a tool cannot do, it says in words: unknown names, missing text, text too long, and no deleting', async (t) => {
  const { call } = await setup(t)
  await call('list_create', { name: 'Gifts', lines: ['Book'] })
  await call('list_create', { name: 'gifts' })
  assert.match((await call('tasks_add', { list: 'Presents', tasks: ['Socks'] })).problem, /There is no list "Presents"\. There are: "Gifts", "gifts"\./)
  assert.match((await call('tasks_add', { list: 'GIFTS', tasks: ['Socks'] })).problem, /More than one list is named "GIFTS": give its id\./)
  assert.match((await call('tasks_add', { list: 'Gifts' })).problem, /"tasks" is needed/)
  assert.match((await call('list_create', { name: '   ' })).problem, /"name" is needed/)
  assert.match((await call('list_create', { name: 'x'.repeat(2001) })).problem, /longer than 2000/)
  assert.match((await call('task_update', { id: 'nope', done: true })).problem, /no line with the id "nope"/)
  const line = (await call('lists_read')).lists[0].lines[0].id as string
  assert.match((await call('task_update', { id: line, text: '' })).problem, /Nothing here deletes a line/)
  assert.match((await call('task_update', { id: line, done: 'yes' })).problem, /"done" must be true or false/)
  assert.match((await call('task_update', { id: line, index: 5 })).problem, /"index" must be a whole number from 0 to 0/)
  assert.match((await call('catalog_read', { catalog: 'films' })).problem, /"catalog" must be one of hardware, games, gym, recipes, wardrobe/)
  // Nothing of a refused call is kept.
  assert.match((await call('list_create', { name: 'Half', lines: ['one', { text: '' }] })).problem, /"text" is needed/)
  assert.deepEqual((await call('lists_read')).lists.map((list: { name: string }) => list.name), ['Gifts', 'gifts'])
})

test('catalogues: a recipe with its ingredients and steps, and rows of the others', async (t) => {
  const { db, call } = await setup(t)
  const made = await call('catalog_entry_add', {
    catalog: 'recipes',
    name: 'Crumble',
    note: 'Serve warm',
    rows: [{ label: '3 apples' }, { label: '150 g raspberries' }, { label: 'sugar', detail: '80 g' }],
    steps: [{ text: 'Preheat oven 180°C' }, { text: 'cut in cubes', from: 1 }, { text: 'mix', from: 1, to: 2 }, { text: 'bake 20 min', from: 3, to: 1 }],
  })
  assert.deepEqual([made.rows, made.steps], [3, 4])
  const read = async () => (await call('catalog_read', { catalog: 'recipes', entry: 'crumble' })).entries[0] as { rows: { id: string; label: string; detail?: string }[]; steps: { id: string; text: string; from?: number; to?: number }[]; note?: string; name: string }
  const crumble = await read()
  assert.deepEqual(crumble.rows.map((row) => [row.label, row.detail]), [['3 apples', undefined], ['150 g raspberries', undefined], ['sugar', '80 g']])
  assert.deepEqual(crumble.steps.map((step) => [step.text, step.from, step.to]), [['Preheat oven 180°C', undefined, undefined], ['cut in cubes', 1, 1], ['mix', 1, 2], ['bake 20 min', 1, 3]])

  // Two more ingredients, a step over them, the last step stretched to take them in, and the first one reworded.
  await call('catalog_rows_add', { catalog: 'recipes', entry: made.id, rows: ['100 g flour', { label: '50 g butter' }] })
  await call('recipe_step_set', { recipe: 'Crumble', text: 'rub in', from: 4, to: 5 })
  await call('recipe_step_set', { recipe: 'Crumble', id: crumble.steps[3]!.id, to: 5, from: 1 })
  await call('recipe_step_set', { recipe: 'Crumble', id: crumble.steps[0]!.id, text: 'Preheat oven 190°C' })
  // A step said before the ingredients may be given ingredients, and one beside them moved before them.
  await call('recipe_step_set', { recipe: 'Crumble', id: crumble.steps[1]!.id, from: 0 })
  await call('catalog_row_update', { catalog: 'recipes', id: crumble.rows[2]!.id, label: 'brown sugar', detail: '', index: 0 })
  await call('catalog_entry_update', { catalog: 'recipes', entry: made.id, name: 'Apple crumble', note: '' })
  // The old name no longer finds it.
  assert.match((await call('catalog_read', { catalog: 'recipes', entry: 'crumble' })).problem, /There is no entry "crumble"\. There are: "Apple crumble"\./)
  const renamed = (await call('catalog_read', { catalog: 'recipes' })).entries[0]
  assert.equal(renamed.name, 'Apple crumble')
  assert.equal(renamed.note, undefined)
  assert.deepEqual(renamed.rows.map((row: { label: string }) => row.label), ['brown sugar', '3 apples', '150 g raspberries', '100 g flour', '50 g butter'])
  // Steps follow their ingredients when the rows are reordered: "mix" is still apples and raspberries.
  assert.deepEqual(renamed.steps.map((step: { text: string; from?: number; to?: number }) => [step.text, step.from, step.to]), [
    ['Preheat oven 190°C', undefined, undefined],
    ['cut in cubes', undefined, undefined],
    ['mix', 2, 3],
    ['bake 20 min', 2, 5],
    ['rub in', 4, 5],
  ])
  assert.deepEqual(exportTodos(db).recipes![0]!.steps![3], { text: 'bake 20 min', from: 2, to: 5 })

  // The other catalogues: a machine, whose rows are parts with their models.
  await call('catalog_entry_add', { catalog: 'hardware', name: 'HIVE', rows: [{ label: 'CPU', detail: 'Ryzen 7' }, { label: 'RAM', detail: '32 GB' }] })
  assert.deepEqual(exportTodos(db).hardware, [{ name: 'HIVE', parts: [{ label: 'CPU', model: 'Ryzen 7' }, { label: 'RAM', model: '32 GB' }] }])
  assert.match((await call('catalog_entry_add', { catalog: 'games', name: 'PC', steps: ['mix'] })).problem, /Only a recipe has steps/)
  assert.match((await call('recipe_step_set', { recipe: 'Apple crumble', text: 'rest', from: 9 })).problem, /"from" must be a whole number from 0 to 5/)
  assert.match((await call('catalog_rows_add', { catalog: 'games', entry: 'PC', rows: ['Doom'] })).problem, /There is no entry "PC"/)

  // The wardrobe: an item is counted, and may carry a flag. No other catalogue takes either.
  const shoes = await call('catalog_entry_add', { catalog: 'wardrobe', name: 'Shoes', rows: [{ label: 'Trainers', detail: 'UK9', count: 2 }, 'Slippers', { label: 'Boots', count: 0, flag: 'find' }] })
  const items = async () => (await call('catalog_read', { catalog: 'wardrobe', entry: shoes.id })).entries[0].rows.map(({ id: _, ...row }: { id: string }) => row)
  assert.deepEqual(await items(), [{ label: 'Trainers', detail: 'UK9', count: 2 }, { label: 'Slippers', count: 1 }, { label: 'Boots', count: 0, flag: 'find' }])
  const ids = (await call('catalog_read', { catalog: 'wardrobe' })).entries[0].rows.map((row: { id: string }) => row.id)
  await call('catalog_row_update', { catalog: 'wardrobe', id: ids[0], count: 3, flag: 'to do' })
  await call('catalog_row_update', { catalog: 'wardrobe', id: ids[2], flag: '' })
  assert.deepEqual(await items(), [{ label: 'Trainers', detail: 'UK9', count: 3, flag: 'todo' }, { label: 'Slippers', count: 1 }, { label: 'Boots', count: 0 }])
  assert.deepEqual(exportTodos(db).wardrobe, [
    { name: 'Shoes', rows: [{ label: 'Trainers', detail: 'UK9', count: 3, flag: 'todo' }, { label: 'Slippers', detail: '', count: 1 }, { label: 'Boots', detail: '', count: 0 }] },
  ])
  assert.match((await call('catalog_row_update', { catalog: 'wardrobe', id: ids[0], flag: 'sell' })).problem, /"flag" must be one of improve, find, give, todo, or empty/)
  assert.match((await call('catalog_row_update', { catalog: 'wardrobe', id: ids[0], count: 1000 })).problem, /"count" must be a whole number from 0 to 999/)
  assert.match((await call('catalog_rows_add', { catalog: 'gym', entry: 'x', rows: [{ label: 'Curl', count: 2 }] })).problem, /There is no entry|Only the wardrobe/)
  // An entry's icon: one emoji, set and taken away in words.
  await call('catalog_entry_update', { catalog: 'wardrobe', entry: 'Shoes', icon: '👟' })
  assert.equal((await call('catalog_read', { catalog: 'wardrobe' })).entries[0].icon, '👟')
  assert.equal(exportTodos(db).wardrobe![0]!.icon, '👟')
  assert.match((await call('catalog_entry_update', { catalog: 'wardrobe', entry: 'Shoes', icon: 'shoe' })).problem, /"icon" must be one emoji, or empty/)
  await call('catalog_entry_update', { catalog: 'wardrobe', entry: 'Shoes', icon: '' })
  assert.equal((await call('catalog_read', { catalog: 'wardrobe' })).entries[0].icon, undefined)
  const family = await call('catalog_entry_add', { catalog: 'gym', name: 'Monday', icon: '🏋️‍♂️' })
  assert.equal((await call('catalog_read', { catalog: 'gym', entry: family.id })).entries[0].icon, '🏋️‍♂️')
  await call('catalog_entry_add', { catalog: 'games', name: 'PC' })
  assert.match((await call('catalog_rows_add', { catalog: 'games', entry: 'PC', rows: [{ label: 'Doom', count: 2 }] })).problem, /Only the wardrobe has a count and a flag/)
})

test('feeds: the articles with their marks, one article as text, and marking', async (t) => {
  const { db, call } = await setup(t)
  const now = Date.UTC(2027, 0, 1)
  db.prepare(`INSERT INTO feeds (id, url, title) VALUES (1, 'https://a.example/feed', 'Alpha'), (2, 'https://b.example/feed', 'Beta')`).run()
  const insert = db.prepare(`INSERT INTO articles (id, feed_id, guid, url, title, author, published_at, fetched_at, excerpt, html, rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  insert.run(1, 1, 'g1', 'https://a.example/1', 'Old news', null, now - 3000, now, 'It happened.', '<p>It <b>happened</b>.</p>', 1)
  insert.run(2, 1, 'g2', 'https://a.example/2', 'Fresh news', 'Ann', now - 1000, now, 'Just now, a thing.', '<h2>Head</h2><p>Just now,<br>a &amp; thing.</p><ul><li>one</li><li>two</li></ul>', 2)
  insert.run(3, 2, 'g3', null, 'Recipe of the week', null, now - 2000, now, 'Crumble again.', '<p>Crumble again.</p>', 3)

  const titles = async (args: Record<string, unknown> = {}) => {
    const { total, articles } = await call('articles_read', args)
    return [total, articles.map((article: { title: string }) => article.title)]
  }
  assert.deepEqual(await titles(), [3, ['Fresh news', 'Recipe of the week', 'Old news']])
  assert.deepEqual(await titles({ feed: 1, limit: 1 }), [2, ['Fresh news']])
  assert.deepEqual(await titles({ search: 'CRUMBLE' }), [1, ['Recipe of the week']])
  assert.deepEqual(await titles({ show: 'saved' }), [0, []])

  assert.deepEqual(await call('article_read', { id: 2 }), {
    id: 2,
    title: 'Fresh news',
    feed: 'Alpha',
    author: 'Ann',
    url: 'https://a.example/2',
    published: new Date(now - 1000).toISOString(),
    read: false,
    saved: false,
    text: 'Head\nJust now,\na & thing.\none\ntwo',
  })
  assert.deepEqual(await call('articles_mark', { ids: [1, 2], read: true }), { marked: 2, read: true })
  assert.deepEqual(await call('articles_mark', { ids: [2], saved: true }), { marked: 1, saved: true })
  assert.deepEqual(await titles(), [1, ['Recipe of the week']])
  assert.deepEqual(await titles({ show: 'saved' }), [1, ['Fresh news']])
  assert.deepEqual(await titles({ show: 'all' }), [3, ['Fresh news', 'Recipe of the week', 'Old news']])
  assert.deepEqual((await call('feeds_read')).feeds, [
    { id: 1, title: 'Alpha', url: 'https://a.example/feed', unread: 0 },
    { id: 2, title: 'Beta', url: 'https://b.example/feed', unread: 1 },
  ])
  await call('articles_mark', { ids: [1], read: false })
  assert.equal((await call('feeds_read')).feeds[0].unread, 1)
  assert.match((await call('articles_mark', { ids: [1, 99], read: true })).problem, /no article with the id 99/)
  assert.match((await call('articles_mark', { ids: [1] })).problem, /Say "read" or "saved"/)
  assert.match((await call('article_read', { id: 99 })).problem, /no article with the id 99/)
})

test('the Vision wall is read, by kind and by tag, and not written', async (t) => {
  const { app, call } = await setup(t)
  const ts = `${String(Date.now()).padStart(13, '0')}-0000-phone`
  const ops = [
    { collection: 'vision', id: 'note1', ts, fields: { kind: 'note', position: 'a1', text: 'Plant tomatoes', tags: 'garden\nspring', addedAt: Date.UTC(2027, 0, 1) } },
    { collection: 'vision', id: 'link1', ts, fields: { kind: 'link', position: 'a0', url: 'https://example.com/x', title: 'A page', by: 'Example', about: 'About it', tags: 'Garden' } },
    { collection: 'vision', id: 'gone1', ts, fields: { kind: 'note', position: 'a2', text: 'Dropped' } },
    { collection: 'vision', id: 'gone1', ts, deleted: true },
  ]
  await app.request('/api/sync', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ v: 2, epoch: null, since: 0, ops }) })
  assert.deepEqual((await call('vision_read')).items, [
    { id: 'link1', kind: 'link', url: 'https://example.com/x', title: 'A page', by: 'Example', about: 'About it', tags: ['Garden'] },
    { id: 'note1', kind: 'note', text: 'Plant tomatoes', tags: ['garden', 'spring'], added: '2027-01-01T00:00:00.000Z' },
  ])
  assert.deepEqual((await call('vision_read', { kind: 'note' })).items.map((item: { id: string }) => item.id), ['note1'])
  assert.deepEqual((await call('vision_read', { tag: 'garden' })).items.map((item: { id: string }) => item.id), ['link1', 'note1'])
})

test('an article becomes plain text, a line for each paragraph', () => {
  assert.equal(plainText('<p>One  two</p>\n<p>Three<br/>four &lt;five&gt;</p><blockquote>Six</blockquote>'), 'One two\nThree\nfour <five>\nSix')
  assert.equal(plainText(''), '')
})
