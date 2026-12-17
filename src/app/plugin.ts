import { registerWhatsNewView } from './whats-new'
import { debounce, Notice, Plugin, TAbstractFile } from 'obsidian'
import { produce } from 'immer'
import type { Draft } from 'immer'
import {
    DEFAULT_ALLOWED_EXTENSIONS,
    DEFAULT_EXCLUDED_FOLDERS,
    createDefaultSettings
} from './types/plugin-settings.intf'
import type { PluginSettings } from './types/plugin-settings.intf'
import { HiddenFoldersAccessSettingsTab } from './settings/settings-tab'
import { HiddenFoldersIndexer } from './services/hidden-folders-indexer'
import {
    clearHandoff,
    isHandoffPending,
    putHandoff,
    type ReloadHandoff,
    takeHandoff
} from './services/reload-handoff'
import { log } from '../utils/log'

const INDEX_PROGRESS_INTERVAL_MS = 500
const COMPLETION_NOTICE_MS = 4000
const ERROR_NOTICE_MS = 8000
/** Per-vault localStorage key of the metadata-cache snapshot. */
export const METADATA_SNAPSHOT_KEY = 'hidden-folders-access:metadata-snapshot'
const SNAPSHOT_SAVE_DELAY_MS = 5000
/**
 * After a reload, the time the next instance has to take over the entries
 * left in the vault. Past it, the unloaded instance removes them itself.
 */
const RELOAD_ADOPTION_GRACE_MS = 30_000

export class HiddenFoldersAccessPlugin extends Plugin {
    override settings: PluginSettings = produce(createDefaultSettings(), () => {})
    indexer: HiddenFoldersIndexer = new HiddenFoldersIndexer(this.app)

    override async onload(): Promise<void> {
        // Must run before anything can call saveData (fresh-install detection)
        registerWhatsNewView(this)
        log('Initializing Hidden Folders Access', 'debug')
        await this.loadSettings()

        this.addSettingTab(new HiddenFoldersAccessSettingsTab(this.app, this))

        // Put the cached metadata of the hidden files back right away: it
        // must happen before Obsidian purges unreferenced metadata (60 s
        // after startup) and before the files are injected on layout ready.
        this.indexer.loadMetadataSnapshot(this.app.loadLocalStorage(METADATA_SNAPSHOT_KEY))
        this.indexer.restoreMetadata(this.settings.enabledFolders)
        this.registerSnapshotTriggers()

        // State left by the previous instance (reload, or quick off and on).
        const handoff = takeHandoff(this.app)

        this.addCommand({
            id: 'rescan-hidden-folders',
            name: 'Rescan hidden folders',
            callback: () => {
                this.runBackgroundSync(this.settings.enabledFolders)
            }
        })

        // Wait until the vault layout is ready so that reconcile* calls
        // don't race with Obsidian's own startup scan.
        this.app.workspace.onLayoutReady(() => {
            void this.initialSync(handoff)
        })
    }

    /**
     * First sync after load. Waits for a removal that the previous instance
     * still runs, and removes the entries it left for folders that are no
     * longer enabled. The enabled ones are adopted by the sync.
     */
    private async initialSync(handoff: ReloadHandoff | null): Promise<void> {
        if (handoff?.pending) {
            log('Waiting for the previous instance to finish its cleanup', 'debug')
            await handoff.pending.catch(() => {})
        }
        const enabled = new Set(this.settings.enabledFolders)
        const unwanted: string[] = []
        for (const path of handoff?.kept ?? []) {
            // A folder deleted from disk in between is skipped by the sync,
            // so it would never adopt or remove these entries.
            if (!enabled.has(path) || !(await this.indexer.pathExistsOnDisk(path))) {
                unwanted.push(path)
            }
        }
        if (unwanted.length > 0) {
            await this.indexer.removeLeftovers(unwanted)
        }
        this.runBackgroundSync(this.settings.enabledFolders)
    }

    override onunload(): void {
        log('Unloading Hidden Folders Access', 'debug')
        // Synchronous save BEFORE teardown: teardown removes the entries.
        this.requestSnapshotSave.cancel()
        this.saveMetadataSnapshot()

        if (this.isReloading()) {
            this.releaseForReload()
            return
        }
        const handoff: ReloadHandoff = { kept: [], pending: null }
        handoff.pending = this.indexer.teardown().finally(() => clearHandoff(this.app, handoff))
        putHandoff(this.app, handoff)
    }

    /**
     * True when this unload is a reload: a hot reload or an update. Obsidian
     * sets `_userDisabled` when the user turns the plugin off, and removes
     * it from `enabledPlugins` first. Both checks read internals; when they
     * are missing, the unload counts as a real disable.
     */
    private isReloading(): boolean {
        const userDisabled: unknown = Reflect.get(this, '_userDisabled')
        if (userDisabled === true) return false
        const plugins: unknown = Reflect.get(this.app, 'plugins')
        if (typeof plugins !== 'object' || plugins === null) return false
        const enabled: unknown = Reflect.get(plugins, 'enabledPlugins')
        return enabled instanceof Set && enabled.has(this.manifest.id)
    }

    /**
     * Leave the injected entries in the vault for the next instance, which
     * adopts them without removing and adding back every file. If no instance
     * takes them over in time (the reload failed), remove them.
     */
    private releaseForReload(): void {
        const kept = this.indexer.release()
        if (kept.length === 0) return
        log(`Keeping ${kept.length} indexed folders for the next instance`, 'debug')
        const handoff: ReloadHandoff = { kept, pending: null }
        putHandoff(this.app, handoff)
        const indexer = this.indexer
        const app = this.app
        // Not registerInterval: the plugin is already unloaded.
        window.setTimeout(() => {
            if (!isHandoffPending(app, handoff)) return
            const cleanup = indexer.removeLeftovers(kept).finally(() => clearHandoff(app, handoff))
            putHandoff(app, { kept: [], pending: cleanup })
        }, RELOAD_ADOPTION_GRACE_MS)
    }

    /**
     * Persist the metadata-cache entries of the indexed hidden files, so the
     * next startup can restore them. localStorage is per vault, synchronous
     * (safe in onunload) and not synced to other devices.
     */
    saveMetadataSnapshot(): void {
        const snapshot = this.indexer.captureMetadataSnapshot(this.settings.enabledFolders)
        if (snapshot === null) return
        try {
            this.app.saveLocalStorage(
                METADATA_SNAPSHOT_KEY,
                snapshot.entries.length > 0 ? snapshot : null
            )
        } catch (err) {
            log('Failed to save the metadata snapshot', 'warn', err)
        }
    }

    private readonly requestSnapshotSave = debounce(
        () => this.saveMetadataSnapshot(),
        SNAPSHOT_SAVE_DELAY_MS,
        true
    )

    /**
     * Save the snapshot (debounced) after the metadata of an indexed hidden
     * file changes, or after such a file is deleted or renamed.
     */
    private registerSnapshotTriggers(): void {
        const onPath = (file: TAbstractFile, oldPath?: string): void => {
            if (
                this.indexer.isIndexedPath(file.path) ||
                (oldPath !== undefined && this.indexer.isIndexedPath(oldPath))
            ) {
                this.requestSnapshotSave()
            }
        }
        this.registerEvent(this.app.metadataCache.on('changed', (file) => onPath(file)))
        this.registerEvent(this.app.vault.on('delete', (file) => onPath(file)))
        this.registerEvent(this.app.vault.on('rename', (file, oldPath) => onPath(file, oldPath)))
    }

    async loadSettings(): Promise<void> {
        const loaded = (await this.loadData()) as Partial<PluginSettings> | null

        this.settings = produce(createDefaultSettings(), (draft: Draft<PluginSettings>) => {
            if (loaded && Array.isArray(loaded.enabledFolders)) {
                draft.enabledFolders = loaded.enabledFolders.filter(
                    (entry): entry is string => typeof entry === 'string'
                )
            }
            if (loaded && Array.isArray(loaded.allowedExtensions)) {
                draft.allowedExtensions = loaded.allowedExtensions
                    .filter((entry): entry is string => typeof entry === 'string')
                    .map((e) => e.replace(/^\./, '').trim().toLowerCase())
                    .filter(Boolean)
            } else {
                // Older installs (pre-allowlist) fall back to the defaults.
                draft.allowedExtensions = [...DEFAULT_ALLOWED_EXTENSIONS]
            }
            if (loaded && Array.isArray(loaded.excludedFolders)) {
                draft.excludedFolders = loaded.excludedFolders
                    .filter((entry): entry is string => typeof entry === 'string')
                    .map((e) => e.trim())
                    .filter(Boolean)
            } else {
                // Older installs (pre-skip-list) get the defaults.
                draft.excludedFolders = [...DEFAULT_EXCLUDED_FOLDERS]
            }
        })

        this.indexer.setAllowedExtensions(this.settings.allowedExtensions)
        this.indexer.setExcludedFolders(this.settings.excludedFolders)
    }

    async saveSettings(): Promise<void> {
        await this.saveData(this.settings)
    }

    /** Serializes settings writes; see updateSettings. */
    private settingsWriteChain: Promise<void> = Promise.resolve()

    /**
     * Apply a mutation to the settings (via immer) and persist the result.
     * The single write path — the settings tab and the domain methods below
     * route every edit through here so persistence happens in exactly one
     * place.
     */
    updateSettings(mutator: (draft: Draft<PluginSettings>) => void): Promise<void> {
        // Persist-then-commit: swap memory only after saveData() succeeds, so
        // a rejected write rolls the control back to the on-disk truth.
        // Serialized: writes queue and each mutation derives from the
        // previous COMMITTED state — without this, overlapping calls produce
        // from the same base across the save await and the second commit
        // silently drops the first edit.
        const run = async (): Promise<void> => {
            const next = produce(this.settings, mutator)
            await this.saveData(next)
            this.settings = next
        }
        const p = this.settingsWriteChain.then(run, run)
        this.settingsWriteChain = p.catch(() => {})
        return p
    }

    /**
     * Replace the allowed-extension list and re-apply it to every currently
     * enabled folder. Returns once the new list is persisted — the rebuild of
     * each folder runs in the background with its own progress notice.
     */
    async updateAllowedExtensions(extensions: readonly string[]): Promise<void> {
        const normalized = Array.from(
            new Set(
                extensions.map((e) => e.replace(/^\./, '').trim().toLowerCase()).filter(Boolean)
            )
        ).sort()

        await this.updateSettings((draft) => {
            draft.allowedExtensions = normalized
        })
        // Side effects only after the write landed: a failed persist must not
        // rebuild the index against a filter that was never stored.
        this.indexer.setAllowedExtensions(normalized)
        this.runBackgroundRebuild(this.settings.enabledFolders)
    }

    /**
     * Replace the excluded folder names and re-apply them to every currently
     * enabled folder, like updateAllowedExtensions.
     */
    async updateExcludedFolders(names: readonly string[]): Promise<void> {
        const normalized = Array.from(new Set(names.map((n) => n.trim()).filter(Boolean))).sort()

        await this.updateSettings((draft) => {
            draft.excludedFolders = normalized
        })
        // Side effects only after the write landed (see updateAllowedExtensions).
        this.indexer.setExcludedFolders(normalized)
        this.runBackgroundRebuild(this.settings.enabledFolders)
    }

    /**
     * Update persisted settings and kick off background indexing.
     * Returns as soon as settings are persisted — the actual indexing/cleanup
     * runs asynchronously with per-folder progress notices.
     */
    async updateEnabledFolders(folders: readonly string[]): Promise<void> {
        const deduped = Array.from(new Set(folders)).sort()
        await this.updateSettings((draft) => {
            draft.enabledFolders = deduped
        })
        // Side effect only after the write landed — see updateSettings.
        this.runBackgroundSync(deduped)
    }

    /**
     * Enable or disable a single folder. The new list is derived INSIDE the
     * mutator, against the previously COMMITTED state: computing it at the
     * call site would capture a pre-commit snapshot, and two quick toggles on
     * different folders would each build on the same base — the second
     * silently dropping the first (the old optimistic tab was immune because
     * it committed synchronously).
     */
    async setFolderEnabled(folder: string, enabled: boolean): Promise<void> {
        let deduped: readonly string[] = []
        await this.updateSettings((draft) => {
            const current = new Set(draft.enabledFolders)
            if (enabled) {
                current.add(folder)
            } else {
                current.delete(folder)
            }
            deduped = Array.from(current).sort()
            draft.enabledFolders = [...deduped]
        })
        // Side effect only after the write landed — see updateSettings.
        this.runBackgroundSync(deduped)
    }

    /**
     * Diff the current indexer state against `target` and spawn one background
     * task per folder that needs to be enabled or disabled.
     */
    private runBackgroundSync(target: readonly string[]): void {
        const desired = new Set(target)
        const current = new Set(this.indexer.getEnabledPrefixes())

        for (const path of desired) {
            if (!current.has(path) && !this.indexer.isBusy(path)) {
                void this.startEnableTask(path)
            }
        }
        for (const path of current) {
            if (!desired.has(path) && !this.indexer.isBusy(path)) {
                this.startDisableTask(path)
            }
        }
    }

    /**
     * Force a full disable + re-enable for every folder in `target`. Used when
     * a setting (allowlist) changes and the existing injected entries need to
     * be rebuilt under the new filter.
     */
    private runBackgroundRebuild(target: readonly string[]): void {
        for (const path of target) {
            if (this.indexer.isBusy(path)) continue
            void this.startRebuildTask(path)
        }
    }

    private async startRebuildTask(path: string): Promise<void> {
        // Skip silently if the folder is no longer on disk — the config entry
        // is preserved and will be indexed again next time it reappears.
        if (!(await this.indexer.pathExistsOnDisk(path))) {
            log(`Skipping rebuild for missing folder "${path}"`, 'debug')
            return
        }

        const notice = new Notice(`Rebuilding index for ${path}…`, 0)
        const tick = window.setInterval(() => {
            const count = this.countLoaded(path)
            notice.setMessage(`Rebuilding index for ${path}… ${count} entries`)
        }, INDEX_PROGRESS_INTERVAL_MS)

        this.indexer
            .disablePath(path)
            .then(() => this.indexer.enablePath(path))
            .then(() => {
                this.requestSnapshotSave()
                const count = this.countLoaded(path)
                notice.setMessage(`Indexed ${path} (${count} entries)`)
                window.setTimeout(() => notice.hide(), COMPLETION_NOTICE_MS)
            })
            .catch((err: unknown) => {
                log(`Rebuild failed for "${path}"`, 'error', err)
                const message = err instanceof Error ? err.message : String(err)
                notice.setMessage(`Failed to rebuild ${path}: ${message}`)
                window.setTimeout(() => notice.hide(), ERROR_NOTICE_MS)
            })
            .finally(() => {
                window.clearInterval(tick)
            })
    }

    private async startEnableTask(path: string): Promise<void> {
        // Skip silently if the configured folder is missing on disk. No notice,
        // no error — the config stays as-is and will be picked up on the next
        // sync (restart, toggle, rescan command) when the folder reappears.
        if (!(await this.indexer.pathExistsOnDisk(path))) {
            log(`Skipping indexing for missing folder "${path}"`, 'debug')
            return
        }

        const notice = new Notice(`Indexing ${path}…`, 0)
        const tick = window.setInterval(() => {
            const count = this.countLoaded(path)
            notice.setMessage(`Indexing ${path}… ${count} entries`)
        }, INDEX_PROGRESS_INTERVAL_MS)

        this.indexer
            .enablePath(path)
            .then(() => {
                this.requestSnapshotSave()
                const count = this.countLoaded(path)
                notice.setMessage(`Indexed ${path} (${count} entries)`)
                window.setTimeout(() => notice.hide(), COMPLETION_NOTICE_MS)
            })
            .catch((err: unknown) => {
                log(`Enable failed for "${path}"`, 'error', err)
                const message = err instanceof Error ? err.message : String(err)
                notice.setMessage(`Failed to index ${path}: ${message}`)
                window.setTimeout(() => notice.hide(), ERROR_NOTICE_MS)
            })
            .finally(() => {
                window.clearInterval(tick)
            })
    }

    private startDisableTask(path: string): void {
        const notice = new Notice(`Removing ${path} from index…`, 0)
        const tick = window.setInterval(() => {
            const remaining = this.countLoaded(path)
            notice.setMessage(`Removing ${path} from index… ${remaining} entries left`)
        }, INDEX_PROGRESS_INTERVAL_MS)

        this.indexer
            .disablePath(path)
            .then(() => {
                this.requestSnapshotSave()
                notice.setMessage(`Removed ${path} from index`)
                window.setTimeout(() => notice.hide(), COMPLETION_NOTICE_MS)
            })
            .catch((err: unknown) => {
                log(`Disable failed for "${path}"`, 'error', err)
                const message = err instanceof Error ? err.message : String(err)
                notice.setMessage(`Failed to remove ${path}: ${message}`)
                window.setTimeout(() => notice.hide(), ERROR_NOTICE_MS)
            })
            .finally(() => {
                window.clearInterval(tick)
            })
    }

    private countLoaded(prefix: string): number {
        const needle = `${prefix}/`
        return this.app.vault
            .getAllLoadedFiles()
            .filter((f) => f.path === prefix || f.path.startsWith(needle)).length
    }
}
