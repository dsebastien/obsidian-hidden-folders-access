import { describe, expect, test } from 'bun:test'
import { clearHandoff, isHandoffPending, putHandoff, takeHandoff } from './reload-handoff'

describe('reload handoff', () => {
    test('take returns the stored handoff once', () => {
        const app = {}
        const handoff = { kept: ['.claude'], pending: null }
        putHandoff(app, handoff)
        expect(isHandoffPending(app, handoff)).toBe(true)
        expect(takeHandoff(app)).toBe(handoff)
        expect(takeHandoff(app)).toBeNull()
        expect(isHandoffPending(app, handoff)).toBe(false)
    })

    test('clear removes only the handoff it is given', () => {
        const app = {}
        const first = { kept: [], pending: null }
        const second = { kept: ['.claude'], pending: null }
        putHandoff(app, first)
        putHandoff(app, second)
        clearHandoff(app, first)
        expect(takeHandoff(app)).toBe(second)
    })

    test('is shared through Symbol.for, so a reloaded module finds it', () => {
        const app = {}
        putHandoff(app, { kept: ['.claude'], pending: null })
        const key = Symbol.for('hidden-folders-access.reload-handoff')
        expect((app as Record<symbol, unknown>)[key]).toEqual({ kept: ['.claude'], pending: null })
    })
})
