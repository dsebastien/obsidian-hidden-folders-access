import { type App, type DataAdapter, normalizePath, TAbstractFile } from 'obsidian'
import { readdir, stat } from 'node:fs/promises'
import { extensionNotAllowed } from '../../utils/extensions'
import { isInExcludedFolder } from '../../utils/excluded-folders'
import { log } from '../../utils/log'
import {
    collectEntries,
    type FileCacheEntry,
    type InternalMetadataCache,
    isUsableMetadataCache,
    type MetadataSnapshot,
    parseSnapshot,
    pruneUnclaimed,
    restoreEntries,
    serializeSnapshot
} from './metadata-cache-snapshot'

type ReconcileFn = (fullPath: string, path: string, silent?: boolean) => Promise<void>
type ListRecursiveChildFn = (parent: string, name: string) => Promise<void>

/**
 * Undocumented internals of the FileSystemAdapter that we rely on.
 * These exist on desktop (FileSystemAdapter) builds of Obsidian.
 * We cast to this shape explicitly rather than polluting the global typings.
 */
interface InternalAdapter extends DataAdapter {
    files?: Record<string, { type: 'file' | 'folder'; realpath: string }>
    watchers?: Record<string, unknown>
    getFullRealPath(path: string): string
    listRecursive(path: string): Promise<void>
    listRecursiveChild: ListRecursiveChildFn
    reconcileFile: ReconcileFn
    reconcileFileInternal(fullPath: string, path: string): Promise<void>
    reconcileFolderCreation(fullPath: string, path: string): Promise<void>
    reconcileDeletion(fullPath: string, path: string, force?: boolean): Promise<void>
    watchHiddenRecursive(path: string): Promise<void>
    stopWatchPath?(path: string): void
    trigger(event: string, ...args: unknown[]): void
}

interface PatchMemo {
    /** The method as found, unbound, so that the restore puts back the same function. */
    originalListRecursiveChild: ListRecursiveChildFn
    originalReconcileFile: ReconcileFn
    /** False when the method came from the prototype: the restore then deletes the own property. */
    ownListRecursiveChild: boolean
    ownReconcileFile: boolean
}

const hasFsENOENT = (err: unknown): boolean =>
    typeof err === 'object' && err !== null && (err as { code?: string }).code === 'ENOENT'

const yieldToEventLoop = (): Promise<void> =>
    new Promise((resolve) => window.setTimeout(resolve, 0))

/**
 * Longest stretch of main-thread work, in ms, between two yields while
 * entries are removed. Each removal fires the vault `delete` event, and in a
 * vault with many plugins one removal can take longer than a frame.
 */
const REMOVAL_TIME_SLICE_MS = 10

/**
 * Makes a set of hidden root-level folders visible to Obsidian's vault cache,
 * metadata cache and Bases by bypassing the built-in hidden-path filter that
 * the data adapter normally applies.
 *
 * Strategy:
 *  1. Monkey-patch `adapter.listRecursiveChild` and `adapter.reconcileFile`.
 *     The originals call an internal `ru(path)` check that drops hidden paths
 *     and routes them through `reconcileDeletion`. Our patches skip that
 *     check for whitelisted paths and go straight to `reconcileFileInternal`.
 *  2. Call `reconcileFolderCreation(path, path)` for each enabled folder.
 *     That cascades through `listRecursive` (and therefore through our
 *     patched `listRecursiveChild`) and populates every descendant.
 *  3. Call `watchHiddenRecursive(path)` so fs.watch events fire on future
 *     changes. Obsidian funnels those events into `reconcileFile` — our
 *     patched version — so live updates keep working.
 *
 * On cleanup we remove the injected entries from the vault, stop watchers
 * and restore the original adapter methods.
 *
 * Restarts: Obsidian forgets the metadata-cache entries of hidden files at
 * each startup. The indexer keeps a snapshot of them (see
 * `metadata-cache-snapshot.ts`) and puts them back before step 2, so
 * unchanged files are not read, hashed and parsed again.
 */
export class HiddenFoldersIndexer {
    private readonly enabledPrefixes = new Set<string>()
    private readonly watchedPrefixes = new Set<string>()
    private readonly inFlight = new Map<string, Promise<void>>()
    private allowedExtensions: Set<string> = new Set()
    private excludedFolders: Set<string> = new Set()
    private patches: PatchMemo | null = null
    /** Last known metadata-cache entries of hidden files, by path. */
    private savedEntries = new Map<string, FileCacheEntry>()
    /** Entries put back by `restoreMetadata` that no file has claimed yet. */
    private readonly restoredByPrefix = new Map<string, Map<string, FileCacheEntry>>()
    /** Set by `release()`: running removals stop, the next instance owns the entries. */
    private released = false

    constructor(private readonly app: App) {}

    /**
     * Replace the extension allowlist. Paths with extensions not in this set
     * are skipped during indexing and when fs events fire. Changing the list
     * only affects future operations — already-injected entries are not
     * retroactively removed. Call `sync()` or toggle the folders to re-apply.
     */
    setAllowedExtensions(extensions: readonly string[]): void {
        this.allowedExtensions = new Set(
            extensions.map((e) => e.replace(/^\./, '').trim().toLowerCase()).filter(Boolean)
        )
    }

    /**
     * Read-only view of the current extension allowlist (lowercase, no dots).
     */
    getAllowedExtensions(): readonly string[] {
        return Array.from(this.allowedExtensions).sort()
    }

    /**
     * Replace the excluded folder names. A path below an enabled root with a
     * folder of one of these names is never indexed, and its subtree is not
     * listed. Like the extension allowlist, changes only affect future
     * operations: rebuild the enabled folders to re-apply.
     */
    setExcludedFolders(names: readonly string[]): void {
        this.excludedFolders = new Set(names.map((n) => n.trim()).filter(Boolean))
    }

    /**
     * Read-only view of the excluded folder names, sorted.
     */
    getExcludedFolders(): readonly string[] {
        return Array.from(this.excludedFolders).sort()
    }

    /**
     * Read-only view of the prefixes that are currently enabled.
     * Does not include prefixes whose enable/disable is still pending.
     */
    getEnabledPrefixes(): readonly string[] {
        return Array.from(this.enabledPrefixes)
    }

    /**
     * True while an enable or disable operation is still running for `rawPath`.
     * The UI uses this to avoid launching duplicate background tasks.
     */
    isBusy(rawPath: string): boolean {
        return this.inFlight.has(this.normalize(rawPath))
    }

    /**
     * List hidden folders (names starting with ".") that sit at the vault root,
     * excluding Obsidian's own config directory.
     */
    async listHiddenRootFolders(): Promise<string[]> {
        const listed = await this.app.vault.adapter.list('/')
        const configDir = normalizePath(this.app.vault.configDir)
        return listed.folders
            .map((p) => p.replace(/^\/+/, ''))
            .filter((name) => name.startsWith('.') && name !== configDir)
            .sort()
    }

    /**
     * True when `rawPath` points to an existing folder at the vault root.
     * Uses `adapter.list('/')` because `adapter.exists`/`stat` apply the
     * built-in hidden-path filter and would report `false` for dot-prefixed
     * names even when they are present on disk.
     */
    async pathExistsOnDisk(rawPath: string): Promise<boolean> {
        const path = this.normalize(rawPath)
        if (path.length === 0) return false
        const rootListing = await this.internalAdapter().list('/')
        const available = rootListing.folders.map((p) => this.normalize(p))
        return available.includes(path)
    }

    /**
     * Load the persisted metadata snapshot. Invalid input gives an empty one.
     */
    loadMetadataSnapshot(raw: unknown): void {
        this.savedEntries = parseSnapshot(raw)
    }

    /**
     * Put the saved metadata-cache entries of the files below `rawPrefixes`
     * back into Obsidian's file cache. Must run before Obsidian's first
     * `cleanupDeletedCache()` (60 s after startup) so that the parsed
     * metadata of those files is not purged, and before the files are
     * injected so that Obsidian sees an unchanged, already-indexed file.
     *
     * Safe to call more than once: live entries are never overwritten.
     * Returns the number of restored entries.
     */
    restoreMetadata(rawPrefixes: readonly string[]): number {
        const cache = this.metadataCacheInternals()
        if (cache === null || this.savedEntries.size === 0) return 0
        // Before initialize(), Obsidian would drop the entries again.
        if (cache.initialized === false) return 0

        let total = 0
        for (const raw of rawPrefixes) {
            const prefix = this.normalize(raw)
            if (prefix.length === 0) continue
            const restored = restoreEntries(cache, this.savedEntries, (p) =>
                this.isUnderPrefix(p, prefix)
            )
            if (restored.size === 0) continue
            const pending = this.restoredByPrefix.get(prefix) ?? new Map<string, FileCacheEntry>()
            for (const [p, e] of restored) pending.set(p, e)
            this.restoredByPrefix.set(prefix, pending)
            total += restored.size
        }
        if (total > 0) log(`Restored ${total} metadata-cache entries`, 'debug')
        return total
    }

    /**
     * Build the snapshot to persist. Folders that are enabled and idle are
     * read from Obsidian's file cache. For the other configured folders
     * (missing on disk, or still being enabled or disabled), the previous
     * entries are kept. Entries of folders that are no longer configured are
     * dropped. Returns null when the metadata cache internals are missing.
     */
    captureMetadataSnapshot(configuredFolders: readonly string[]): MetadataSnapshot | null {
        const cache = this.metadataCacheInternals()
        if (cache === null) return null

        const configured = configuredFolders.map((p) => this.normalize(p)).filter(Boolean)
        const live = configured.filter((p) => this.enabledPrefixes.has(p) && !this.inFlight.has(p))
        const ownerOf = (path: string): string | undefined =>
            configured.find((prefix) => this.isUnderPrefix(path, prefix))

        const next = new Map<string, FileCacheEntry>()
        for (const [path, entry] of this.savedEntries) {
            const owner = ownerOf(path)
            if (owner !== undefined && !live.includes(owner)) next.set(path, entry)
        }
        if (live.length > 0) {
            const fresh = collectEntries(cache, (path) =>
                live.some((prefix) => this.isUnderPrefix(path, prefix))
            )
            for (const [path, entry] of fresh) next.set(path, entry)
        }

        this.savedEntries = next
        return serializeSnapshot(next)
    }

    /**
     * True when `path` is inside a folder that is currently enabled.
     */
    isIndexedPath(path: string): boolean {
        return this.isAnyEnabled(this.normalize(path))
    }

    /**
     * Enable indexing for a set of hidden folders. Any folder already enabled
     * is left untouched. Any folder currently enabled but missing from `paths`
     * is disabled.
     */
    async sync(paths: readonly string[]): Promise<void> {
        const wanted = new Set(paths.map((p) => this.normalize(p)).filter((p) => p.length > 0))

        for (const existing of Array.from(this.enabledPrefixes)) {
            if (!wanted.has(existing)) {
                await this.disablePath(existing)
            }
        }

        for (const target of wanted) {
            if (!this.enabledPrefixes.has(target)) {
                await this.enablePath(target)
            }
        }
    }

    async enablePath(rawPath: string): Promise<void> {
        const path = this.normalize(rawPath)
        if (path.length === 0) return
        if (this.enabledPrefixes.has(path)) return

        const existing = this.inFlight.get(path)
        if (existing) return existing

        const task = this.runEnable(path)
        this.inFlight.set(path, task)
        try {
            await task
        } finally {
            this.inFlight.delete(path)
        }
    }

    private async runEnable(path: string): Promise<void> {
        const adapter = this.internalAdapter()
        // A configured folder may be missing on disk — the user could have
        // deleted it externally, or it may not be created yet. Skip silently
        // and leave the config untouched so the folder is picked up again on
        // the next sync (restart, toggle, rescan command) if it reappears.
        if (!(await this.pathExistsOnDisk(path))) {
            this.pruneRestored(path)
            log(`Hidden folder "${path}" does not exist on disk — skipping`, 'debug')
            return
        }

        this.enabledPrefixes.add(path)
        this.ensurePatched()
        // Before the cascade: each injected file then finds its entry.
        this.restoreMetadata([path])

        // A previous instance of the plugin (before a reload) can have left
        // the entries in the vault. `reconcileFolderCreation` does nothing for
        // a folder that is already known, so walk the tree instead: only new,
        // changed and deleted files cause events.
        const adopt = this.isKnownToAdapter(path)

        // Obsidian's reconcile* methods take the logical vault path in both
        // arguments. The second arg is the insensitive/normalized variant —
        // on sensitive filesystems it's identical to the first.
        try {
            if (adopt) {
                await this.resyncTree(path)
            } else {
                await adapter.reconcileFolderCreation(path, path)
            }
        } catch (err) {
            log(`Failed to reconcile folder "${path}"`, 'error', err)
            this.enabledPrefixes.delete(path)
            throw err
        } finally {
            // The cascade injects files synchronously as it walks, so every
            // file that exists has claimed its entry by now.
            this.pruneRestored(path)
        }

        try {
            await adapter.watchHiddenRecursive(path)
            this.watchedPrefixes.add(path)
        } catch (err) {
            log(`Failed to start file watcher for "${path}"`, 'warn', err)
        }

        log(`${adopt ? 'Adopted' : 'Enabled'} hidden folder indexing for "${path}"`, 'debug')
    }

    /**
     * Bring the entries below `root`, which are already in the vault, in line
     * with the disk. Each child goes through the patched `listRecursiveChild`:
     * Obsidian adds a new file or folder, fires `modified` for a file whose
     * mtime or size changed, and does nothing for an unchanged one. Entries
     * whose path is gone from disk, or is now in an excluded folder, are
     * removed. Symbolic links are not followed.
     */
    private async resyncTree(root: string): Promise<void> {
        const adapter = this.internalAdapter()
        const onDisk = new Set<string>([root])

        const walk = async (dir: string): Promise<void> => {
            let children: { name: string; isDirectory(): boolean }[]
            try {
                children = await readdir(adapter.getFullRealPath(dir), { withFileTypes: true })
            } catch (err) {
                if (hasFsENOENT(err)) return
                throw err
            }
            await Promise.all(
                children.map(async (child) => {
                    const path = this.normalize(`${dir}/${child.name}`)
                    if (isInExcludedFolder(path, this.excludedFolders)) return
                    onDisk.add(path)
                    await adapter.listRecursiveChild(dir, child.name)
                    if (child.isDirectory()) await walk(path)
                })
            )
        }
        await walk(root)

        const stale = this.app.vault
            .getAllLoadedFiles()
            .filter((f: TAbstractFile) => this.isUnderPrefix(f.path, root) && !onDisk.has(f.path))
            .map((f) => f.path)
        if (stale.length > 0) {
            log(`Removing ${stale.length} entries of "${root}" gone from disk`, 'debug')
            await this.removeEntries(stale, () => false)
        }
    }

    private isKnownToAdapter(path: string): boolean {
        const files = this.internalAdapter().files
        return files !== undefined && Object.hasOwn(files, path)
    }

    async disablePath(rawPath: string): Promise<void> {
        const path = this.normalize(rawPath)
        if (!this.enabledPrefixes.has(path)) return

        const existing = this.inFlight.get(path)
        if (existing) return existing

        const task = this.runDisable(path)
        this.inFlight.set(path, task)
        try {
            await task
        } finally {
            this.inFlight.delete(path)
        }
    }

    private async runDisable(path: string): Promise<void> {
        this.stopWatchers(path)

        const toRemove = this.app.vault
            .getAllLoadedFiles()
            .filter((f: TAbstractFile) => this.isUnderPrefix(f.path, path))
            .map((f) => f.path)
        // After release(), the next instance of the plugin owns the entries.
        await this.removeEntries(toRemove, () => this.released)

        this.enabledPrefixes.delete(path)

        if (this.enabledPrefixes.size === 0) {
            this.restorePatches()
        }

        log(`Disabled hidden folder indexing for "${path}"`, 'debug')
    }

    /**
     * Remove `paths` from the vault, bottom-up so that folders are empty
     * before they are removed. Yields to the event loop after each
     * `REMOVAL_TIME_SLICE_MS` of work, so the UI stays responsive even when
     * the `delete` listeners of other plugins are slow. Stops early when
     * `shouldStop` returns true.
     */
    private async removeEntries(
        paths: readonly string[],
        shouldStop: () => boolean
    ): Promise<void> {
        const adapter = this.internalAdapter()
        const ordered = [...paths].sort((a, b) => b.length - a.length)
        let sliceStart = performance.now()
        for (const path of ordered) {
            if (shouldStop()) return
            try {
                adapter.trigger('raw', path)
                await adapter.reconcileDeletion(path, path, true)
            } catch (err) {
                log(`Failed to remove "${path}" from vault`, 'warn', err)
            }
            if (performance.now() - sliceStart >= REMOVAL_TIME_SLICE_MS) {
                await yieldToEventLoop()
                sliceStart = performance.now()
            }
        }
    }

    /**
     * Stop the watchers registered under `prefix`.
     */
    private stopWatchers(prefix: string): void {
        const adapter = this.internalAdapter()
        const watchers = adapter.watchers ?? {}
        for (const key of Object.keys(watchers)) {
            if (this.isUnderPrefix(key, prefix)) {
                try {
                    adapter.stopWatchPath?.(key)
                } catch (err) {
                    log(`Failed to stop watcher for "${key}"`, 'warn', err)
                }
            }
        }
        this.watchedPrefixes.delete(prefix)
    }

    /**
     * Remove all patches and all injected entries. Safe to call on unload.
     */
    async teardown(): Promise<void> {
        for (const path of Array.from(this.enabledPrefixes)) {
            await this.disablePath(path)
        }
        this.restorePatches()
    }

    /**
     * Unload without removing the injected entries: for a reload of the
     * plugin, where the next instance adopts them (see `resyncTree`). Stops
     * the watchers, restores the adapter methods and stops any running
     * removal. Synchronous, so it completes inside `onunload`.
     *
     * Returns the folders whose entries stay in the vault.
     */
    release(): string[] {
        this.released = true
        const kept = Array.from(this.enabledPrefixes)
        for (const path of kept) this.stopWatchers(path)
        this.enabledPrefixes.clear()
        this.restoredByPrefix.clear()
        this.restorePatches()
        return kept
    }

    /**
     * Remove the entries below `rawPrefixes` that a released instance left in
     * the vault, when no next instance adopts them (the folder is no longer
     * enabled, or no instance loaded).
     */
    async removeLeftovers(rawPrefixes: readonly string[]): Promise<void> {
        for (const raw of rawPrefixes) {
            const prefix = this.normalize(raw)
            if (prefix.length === 0 || this.enabledPrefixes.has(prefix)) continue
            const leftovers = this.app.vault
                .getAllLoadedFiles()
                .filter((f: TAbstractFile) => this.isUnderPrefix(f.path, prefix))
                .map((f) => f.path)
            if (leftovers.length === 0) continue
            log(`Removing ${leftovers.length} leftover entries of "${prefix}"`, 'debug')
            await this.removeEntries(leftovers, () => this.enabledPrefixes.has(prefix))
        }
    }

    /**
     * Remove the restored entries below `prefix` that no injected file
     * claimed (file deleted on disk, or filtered out by the settings).
     */
    private pruneRestored(prefix: string): void {
        const restored = this.restoredByPrefix.get(prefix)
        if (!restored) return
        this.restoredByPrefix.delete(prefix)
        const cache = this.metadataCacheInternals()
        if (cache === null) return
        const removed = pruneUnclaimed(
            cache,
            restored,
            (p) => this.app.vault.getAbstractFileByPath(p) !== null
        )
        if (removed > 0) log(`Dropped ${removed} unclaimed metadata-cache entries`, 'debug')
    }

    private metadataCacheInternals(): InternalMetadataCache | null {
        const cache: unknown = this.app.metadataCache
        return isUsableMetadataCache(cache) ? cache : null
    }

    private ensurePatched(): void {
        if (this.patches !== null) return

        const adapter = this.internalAdapter()
        const originalListRecursiveChild = adapter.listRecursiveChild
        const originalReconcileFile = adapter.reconcileFile
        const ownListRecursiveChild = Object.hasOwn(adapter, 'listRecursiveChild')
        const ownReconcileFile = Object.hasOwn(adapter, 'reconcileFile')
        const isEnabled = (path: string | undefined): boolean =>
            typeof path === 'string' && this.isAnyEnabled(path)

        adapter.listRecursiveChild = async (parent: string, name: string): Promise<void> => {
            const combined = parent === '' ? name : `${parent}/${name}`
            const normalized = this.normalize(combined)
            if (!isEnabled(normalized)) {
                return originalListRecursiveChild.call(adapter, parent, name)
            }
            // An excluded folder is never reconciled, so its subtree is never listed.
            if (isInExcludedFolder(normalized, this.excludedFolders)) {
                return
            }
            if (await this.shouldSkipByExtension(adapter, normalized)) {
                return
            }
            adapter.trigger('raw', normalized)
            try {
                await adapter.reconcileFileInternal(normalized, normalized)
            } catch (err) {
                if (hasFsENOENT(err)) {
                    await adapter.reconcileDeletion(normalized, normalized, true)
                } else {
                    log(`listRecursiveChild failed for "${normalized}"`, 'warn', err)
                }
            }
        }

        adapter.reconcileFile = async (e: string, t: string, silent?: boolean): Promise<void> => {
            if (!isEnabled(t)) {
                return originalReconcileFile.call(adapter, e, t, silent)
            }
            // Watcher events from inside an excluded folder (a package install) are dropped.
            if (isInExcludedFolder(t, this.excludedFolders)) {
                return
            }
            if (await this.shouldSkipByExtension(adapter, t)) {
                return
            }
            const flag = silent ?? true
            adapter.trigger('raw', t)
            try {
                await adapter.reconcileFileInternal(e, t)
            } catch (err) {
                if (hasFsENOENT(err)) {
                    await adapter.reconcileDeletion(e, t, flag)
                } else {
                    log(`reconcileFile failed for "${t}"`, 'warn', err)
                }
            }
        }

        this.patches = {
            originalListRecursiveChild,
            originalReconcileFile,
            ownListRecursiveChild,
            ownReconcileFile
        }
    }

    private restorePatches(): void {
        if (this.patches === null) return
        const adapter = this.internalAdapter()
        const memo = this.patches
        // Put back exactly what was there, so that reloads do not stack wrappers.
        if (memo.ownListRecursiveChild) {
            adapter.listRecursiveChild = memo.originalListRecursiveChild
        } else {
            delete (adapter as Partial<InternalAdapter>).listRecursiveChild
        }
        if (memo.ownReconcileFile) {
            adapter.reconcileFile = memo.originalReconcileFile
        } else {
            delete (adapter as Partial<InternalAdapter>).reconcileFile
        }
        this.patches = null
    }

    /**
     * Returns true when `path` points to a regular file whose extension is
     * not on the allowlist. Folders, symlinks, and paths that no longer exist
     * are always allowed through — the downstream reconcile logic handles them.
     *
     * Uses `fs.stat` (desktop-only) to distinguish files from folders reliably,
     * since folder names can contain dots and file names can lack extensions.
     */
    private async shouldSkipByExtension(adapter: InternalAdapter, path: string): Promise<boolean> {
        if (!extensionNotAllowed(path, this.allowedExtensions)) return false
        let fullPath: string
        try {
            fullPath = adapter.getFullRealPath(path)
        } catch {
            return false
        }
        try {
            const s = await stat(fullPath)
            return s.isFile()
        } catch {
            return false
        }
    }

    private isAnyEnabled(path: string): boolean {
        for (const prefix of this.enabledPrefixes) {
            if (this.isUnderPrefix(path, prefix)) return true
        }
        return false
    }

    private isUnderPrefix(path: string, prefix: string): boolean {
        if (path === prefix) return true
        return path.startsWith(`${prefix}/`)
    }

    private normalize(path: string): string {
        return normalizePath(path).replace(/^\/+|\/+$/g, '')
    }

    private internalAdapter(): InternalAdapter {
        return this.app.vault.adapter as unknown as InternalAdapter
    }
}
