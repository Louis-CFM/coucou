package com.coucou.android.mochi.skin

import android.content.Context

/**
 * The skins the wardrobe offers: the 26 files shipped in `assets/skins` (copies of windows/src/mochi/skin-files, kept equal by
 * SkinAssetsTest). A worn skin is stored and exchanged as `skin:<id>`, the same value the computer's own wardrobe uses, so a
 * phone that follows the computer wears what the computer wears. A `skin:` value this build does not know reads as "auto", like
 * any outfit a build does not know.
 */
internal object SkinCatalog {
    const val PREFIX = "skin:"
    private const val ASSET_DIR = "skins"

    @Volatile private var skins: Map<String, Skin> = emptyMap()
    @Volatile private var loaded = false

    /** The shipped skins, from the app's assets. Safe to call again; reads the files once. */
    fun ensureLoaded(context: Context) {
        if (loaded) return
        synchronized(this) {
            if (loaded) return
            val assets = context.applicationContext.assets
            val texts = (assets.list(ASSET_DIR) ?: emptyArray()).filter { it.endsWith(".json") }.sorted()
                .mapNotNull { name -> runCatching { assets.open("$ASSET_DIR/$name").bufferedReader().use { it.readText() } }.getOrNull() }
            install(texts)
        }
    }

    /** Replaces the catalog with the skins in [texts] (file contents); a file that is not a usable skin is left out. */
    fun install(texts: List<String>) {
        val next = LinkedHashMap<String, Skin>()
        for (text in texts) SkinParser.parse(text)?.let { next[it.id] = it }
        skins = next
        loaded = true
    }

    fun skinFor(selection: String?): Skin? =
        if (selection != null && selection.startsWith(PREFIX)) skins[selection.substring(PREFIX.length)] else null

    fun isSelection(raw: String?): Boolean = skinFor(raw) != null

    /** Every skin offered in the wardrobe, as stored values, in a stable order. */
    fun selections(): List<String> = skins.keys.sorted().map { PREFIX + it }

    /** The name shown for a skin value (its own name; the shipped files carry no translations). */
    fun label(selection: String): String = skinFor(selection)?.name ?: selection
}
