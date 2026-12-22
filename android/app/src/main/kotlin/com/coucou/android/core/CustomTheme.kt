package com.coucou.android.core

import java.io.InputStream
import org.json.JSONObject
import org.json.JSONTokener

/**
 * A theme the user brings as a small JSON file (Settings > Display > Import a theme file):
 *
 *     {"name": "Midnight", "background": "#0B0F1A", "text": "#E6EAF5", "accent": "#7AA2FF"}
 *
 * Required: `background`, `text`, `accent`, each `#RRGGBB` or `#AARRGGBB` (nothing else: no names, no `#RGB`, no `rgb()`; an alpha other than FF is
 * refused because a see-through colour has no contrast to check). Optional: `name`, `surface` (cards), `line` (borders), `textDim`,
 * `onAccent` (the label on an accent button), `danger`, and `dark` (true/false; by default it follows the background's lightness).
 * Everything else is derived from those, so a three-colour file is a full theme. A file whose text is hard to read on its
 * background (WCAG contrast under 4.5) is refused: the app must stay usable. Mochi and the state colours are not themed.
 *
 * Pure Kotlin on purpose (like [Tokens] and [Palette]): TokensTest-style checks run on the JVM.
 */
object CustomTheme {
    /** A theme file is a few lines; anything bigger is not one. */
    const val MAX_BYTES = 4096
    private const val MAX_NAME = 40
    private const val MIN_TEXT_CONTRAST = 4.5

    class Parsed(val name: String, val tokens: Tokens, val palette: Palette)

    /** The theme in [json], or null if it is not JSON, lacks a required colour, has a bad colour, or is unreadable. Never throws. */
    fun parse(json: String?): Parsed? {
        if (json.isNullOrBlank() || json.toByteArray(Charsets.UTF_8).size > MAX_BYTES) return null
        // Android's own org.json is far more lenient than the one the unit tests run on (JSONObject(String) ignores whatever follows the
        // closing brace, for one), so the shape is checked here: one object, nothing after it. A file then means the same on a phone and on the JVM.
        val trimmed = json.trim()
        if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) return null
        val o = try {
            val tokener = JSONTokener(trimmed)
            val first = tokener.nextValue() as? JSONObject ?: return null
            if (tokener.nextClean() != '\u0000') return null
            first
        } catch (e: Exception) { return null } catch (e: StackOverflowError) { return null }
        // A key that is present but wrong refuses the whole file; an absent optional key is derived.
        val bg = hex(o.opt("background")) ?: return null
        val text = hex(o.opt("text")) ?: return null
        val accent = hex(o.opt("accent")) ?: return null
        val surface = if (o.has("surface")) hex(o.opt("surface")) ?: return null else null
        val line = if (o.has("line")) hex(o.opt("line")) ?: return null else null
        val dim = if (o.has("textDim")) hex(o.opt("textDim")) ?: return null else null
        val onAccentGiven = if (o.has("onAccent")) hex(o.opt("onAccent")) ?: return null else null
        val dangerGiven = if (o.has("danger")) hex(o.opt("danger")) ?: return null else null
        val dark = when (val d = o.opt("dark")) {
            null, JSONObject.NULL -> Palette.contrast(bg, BLACK) < Palette.contrast(bg, WHITE)
            is Boolean -> d
            else -> return null
        }
        // Readable text is a hard rule (WCAG AA, 4.5:1) on every surface the app draws text on: a file that breaks it is refused, whether
        // the colour was given or came out of the derivation below (a derived colour is pulled back toward the page until it holds).
        fun reads(fg: Long, bgs: List<Long>, min: Double = MIN_TEXT_CONTRAST) = bgs.all { Palette.contrast(fg, it) >= min }
        if (!reads(text, listOf(bg))) return null
        if (surface != null && !reads(text, listOf(surface))) return null

        val name = (o.opt("name") as? String).orEmpty()
            // Control and invisible formatting characters (a right-to-left override, say) are dropped: the name is shown in Settings.
            .filter { !it.isISOControl() && Character.getType(it) != Character.FORMAT.toInt() }
            .trim().take(MAX_NAME).trimEnd { it.isHighSurrogate() }.ifBlank { "Custom" }
        val textFits = { c: Long -> reads(text, listOf(c)) }
        val panel = surface ?: pullBack(bg, text, 0.06, textFits)
        val panel2 = pullBack(panel, text, 0.06, textFits)
        val secondary = pullBack(panel, text, 0.10, textFits)
        val border = line ?: mix(bg, text, 0.15)
        val onPage = listOf(bg, panel)
        if (dim != null && !reads(dim, onPage)) return null
        val textDim = dim ?: pullBack(text, bg, 0.30) { reads(it, onPage) }
        val textFaint = pullBack(text, bg, 0.50) { reads(it, onPage, 3.0) } // large text and icons only
        // The accent is a button fill (and a link): it must stand out from the page and the cards (3:1), and its label must be readable.
        if (!reads(accent, onPage, 3.0)) return null
        if (onAccentGiven != null && !reads(onAccentGiven, listOf(accent))) return null
        val onAccent = onAccentGiven ?: listOf(BLACK_INK, WHITE, BLACK).first { reads(it, listOf(accent)) }
        val base = if (dark) Tokens.DARK else Tokens.LIGHT
        val other = if (dark) Tokens.LIGHT else Tokens.DARK
        if (dangerGiven != null && !reads(dangerGiven, onPage)) return null
        // The state colours are not themed; where ours would not read on the new surfaces, the other set's, then the text colour.
        fun keep(pick: (Tokens) -> Long, bgs: List<Long>, min: Double) =
            listOf(pick(base), pick(other), text).first { reads(it, bgs, min) }
        val danger = dangerGiven ?: keep({ it.danger }, onPage, MIN_TEXT_CONTRAST)
        val online = keep({ it.online }, onPage, 3.0)
        val diffAdded = keep({ it.diffAdded }, listOf(panel), MIN_TEXT_CONTRAST)
        val diffRemoved = keep({ it.diffRemoved }, listOf(panel), MIN_TEXT_CONTRAST)

        val tokens = base.copy(
            bg = bg, panel = panel, panel2 = panel2, line = border,
            text = text, textDim = textDim, textFaint = textFaint,
            primaryButton = accent, onPrimaryButton = onAccent, secondaryButton = secondary,
            danger = danger, online = online, diffAdded = diffAdded, diffRemoved = diffRemoved,
            isDark = dark,
            hero = panel, sheet = panel,
            heroText = text, heroTextDim = textDim,
            heroPrimary = accent, heroOnPrimary = onAccent, heroButton = secondary,
            heroLine = border,
        )
        val palette = Palette(
            background = bg, card = panel, line = border,
            text = text, textDim = textDim, accent = accent, onAccent = onAccent, error = danger,
        )
        return Parsed(name, tokens, palette)
    }

    /** The name to show for a stored theme, or null if it no longer parses. */
    fun nameOf(json: String?): String? = parse(json)?.name

    /**
     * The text of a theme file read from [input], or null if it is longer than [MAX_BYTES], is not UTF-8 text or cannot be read.
     * Reads at most [MAX_BYTES] + 1 bytes, so a huge file never fills the memory.
     */
    fun readLimited(input: InputStream): String? = try {
        val buf = java.io.ByteArrayOutputStream()
        val chunk = ByteArray(1024)
        var total = 0
        while (true) {
            val n = input.read(chunk, 0, minOf(chunk.size, MAX_BYTES + 1 - total))
            if (n <= 0) break
            buf.write(chunk, 0, n)
            total += n
            if (total > MAX_BYTES) break
        }
        if (total > MAX_BYTES) null
        else Charsets.UTF_8.newDecoder().decode(java.nio.ByteBuffer.wrap(buf.toByteArray())).toString().removePrefix("\uFEFF")
    } catch (e: Exception) {
        null
    }

    private const val BLACK = 0xFF000000
    private const val WHITE = 0xFFFFFFFF
    private const val BLACK_INK = 0xFF0B0C0E

    private val HEX = Regex("#(?:[0-9a-fA-F]{2})?[0-9a-fA-F]{6}")

    /** "#RRGGBB" or "#AARRGGBB" (the # is required, no spaces) as 0xFFRRGGBB; anything else, or an alpha other than FF, is null. */
    internal fun hex(v: Any?): Long? {
        val s = v as? String ?: return null
        if (!HEX.matches(s)) return null
        val d = s.substring(1).toLong(16)
        val argb = if (s.length == 9) d else 0xFF000000 or d
        return if ((argb ushr 24) == 0xFFL) argb else null
    }

    /** [a] moved [t] of the way to [b], or less (halving, six times) until [fits] holds; [a] itself, which must fit, if nothing else does. */
    internal fun pullBack(a: Long, b: Long, t: Double, fits: (Long) -> Boolean): Long {
        var x = t
        repeat(6) {
            val m = mix(a, b, x)
            if (fits(m)) return m
            x /= 2
        }
        return a
    }

    /** [a] moved [t] (0..1) of the way to [b], channel by channel, opaque. */
    internal fun mix(a: Long, b: Long, t: Double): Long {
        fun ch(shift: Int): Long {
            val x = ((a shr shift) and 0xFF).toDouble()
            val y = ((b shr shift) and 0xFF).toDouble()
            return Math.round(x + (y - x) * t).coerceIn(0L, 255L)
        }
        return 0xFF000000 or (ch(16) shl 16) or (ch(8) shl 8) or ch(0)
    }
}
