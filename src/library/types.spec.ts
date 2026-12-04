import { describe, expect, it } from 'vitest'
import serverLibrary from '../../server/src/routes/library.ts?raw'
import { CREDIT_ROLE_NOUNS } from './types'

// #603: the people tab's nouns come from the server (GET /library/credits),
// and the search palette names the people it finds from the graph with the
// same ones, so the two lists are held together here.
describe('the nouns for what a person did', () => {
  it("are the server's own, in its order", () => {
    const table = serverLibrary.slice(serverLibrary.indexOf('const ROLE_NOUNS = {'))
    const server = [...table.slice(0, table.indexOf('}')).matchAll(/(\w+): "([^"]+)"/g)].map((m) => [m[1], m[2]])
    expect(server).toHaveLength(9)
    expect(Object.entries(CREDIT_ROLE_NOUNS)).toEqual(server)
  })
})
