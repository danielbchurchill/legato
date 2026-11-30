import { describe, expect, it } from 'vitest'
import { accountWords, gateCopy } from './gateCopy'

describe("Account's words, by who's reading", () => {
  it("drops the server and its address in the desktop app's own case", () => {
    expect(accountWords(true, '127.0.0.1:8899')).toEqual({ role: 'owner', where: 'on this computer' })
    expect(accountWords(false, 'musicbox:8899')).toEqual({ role: "this server's owner", where: 'on musicbox:8899' })
    // The same test the first screen's wording uses.
    expect(gateCopy(true).createTitle).not.toMatch(/server/)
  })
})
