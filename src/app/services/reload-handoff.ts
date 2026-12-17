/**
 * Passes state from an unloaded instance of the plugin to the next one.
 *
 * A reload (hot reload, update) unloads the old instance and loads a new
 * module, so module-level state does not survive it. The handoff is stored on
 * the `app` object under a `Symbol.for` key, which both module copies resolve
 * to the same symbol.
 *
 * - `kept`: the enabled folders whose entries the old instance left in the
 *   vault (reload). The new instance adopts the ones it still wants and
 *   removes the others.
 * - `pending`: a removal that is still running (the user turned the plugin
 *   off). The next instance waits for it before it indexes anything, so the
 *   two instances never add and remove the same entries at the same time.
 */
export interface ReloadHandoff {
    kept: readonly string[]
    pending: Promise<void> | null
}

const HANDOFF_KEY = Symbol.for('hidden-folders-access.reload-handoff')

type HandoffHost = Record<symbol, ReloadHandoff | undefined>

export const putHandoff = (app: object, handoff: ReloadHandoff): void => {
    ;(app as HandoffHost)[HANDOFF_KEY] = handoff
}

/** True while `handoff` is still the one stored on `app` (nobody took it). */
export const isHandoffPending = (app: object, handoff: ReloadHandoff): boolean =>
    (app as HandoffHost)[HANDOFF_KEY] === handoff

/** Remove and return the stored handoff, if any. */
export const takeHandoff = (app: object): ReloadHandoff | null => {
    const host = app as HandoffHost
    const handoff = host[HANDOFF_KEY]
    if (handoff === undefined) return null
    delete host[HANDOFF_KEY]
    return handoff
}

/** Remove `handoff` from `app` only if it is still the stored one. */
export const clearHandoff = (app: object, handoff: ReloadHandoff): void => {
    if (isHandoffPending(app, handoff)) takeHandoff(app)
}
