package com.coucou.android.mochi.skin

import com.coucou.android.mochi.outfit.Css

/**
 * Skins: Mochi's outfits as data files (windows/src/mochi/skins.ts, from Coucou 0.7.0 for Windows and Linux). A skin is a small JSON
 * file: an id, a name, and shapes placed with short formulas around Mochi's head. This is the file format and its checks; the
 * drawing is in SkinDraw.kt. Every number, colour and count of a file is checked, so a broken file is refused rather than drawn.
 */

/** A number or a formula. */
internal sealed interface Num {
    data class Const(val v: Double) : Num
    data class Expr(val source: String, val f: Formula) : Num
}

internal enum class Layer { FRONT, BEHIND, BODY }
internal enum class Kind { HAT, FACE }

internal sealed interface Fill {
    data class Color(val css: String) : Fill
    data class Gradient(val from: String, val to: String, val x0: Num, val y0: Num, val x1: Num, val y1: Num) : Fill
}

internal sealed interface Shape {
    data class Paint(val base: Base, val geometry: Geometry) : Shape
    data class Repeat(val count: Num, val every: Int?, val name: String, val vars: List<Pair<String, Num>>, val shapes: List<Shape>) : Shape
}

internal data class Base(
    val whenPositive: Num? = null,
    val fill: Fill? = null,
    val stroke: String? = null,
    val lineWidth: Num? = null,
    val layer: Layer? = null,
    val follow: Boolean = false,
    val clip: Boolean = false,
)

internal sealed interface Geometry {
    data class Rect(val x: Num, val y: Num, val w: Num, val h: Num, val r: Num?) : Geometry
    data class Ellipse(val x: Num, val y: Num, val w: Num, val h: Num) : Geometry
    data class Dome(val cx: Num, val cy: Num, val r: Num, val base: Num) : Geometry
    data class Heart(val x: Num, val y: Num, val size: Num) : Geometry
    data class Poly(val points: List<Pair<Num, Num>>) : Geometry
    data class Band(val x: Num, val top: Num, val bottom: Num, val from: Num?, val to: Num?, val steps: Int?) : Geometry
    data class Meridian(val lon: Num, val width: Num, val from: Num?, val to: Num?, val steps: Int?) : Geometry
}

internal class Skin(
    val id: String,
    val name: String,
    /** Names in other languages, by language code ("it", "pt-BR"...). */
    val names: Map<String, String>,
    /** Hats drop onto the head when put on; "face" things just fade in. */
    val kind: Kind,
    val layer: Layer,
    /** Recolours the character's body (top-right, bottom-left), as the pumpkin does. */
    val body: Pair<String, String>?,
    /** The colour of the halo behind Mochi while he wears it (else the colour of his state). */
    val glow: String?,
    /** How far Mochi's eyes may travel up and down while he wears it, 0.1 to 1. */
    val lookRange: Double,
    /** Named formulas, evaluated in order, usable by the shapes below them. */
    val vars: List<Pair<String, Num>>,
    val shapes: List<Shape>,
)

internal object SkinParser {
    private const val MAX_SHAPES = 120
    private val NAME = Regex("""^[A-Za-z_]\w*$""")
    private val ID = Regex("""^[A-Za-z0-9_-]{1,40}$""")
    private val COLOR = Regex("""^(?:#[0-9a-f]{3,8}|rgba?\(\s*[\d.]+\s*(?:,\s*[\d.]+\s*){2,3}\))$""", RegexOption.IGNORE_CASE)

    /** A file's text, or null when it is not a usable skin. */
    fun parse(text: String): Skin? = try {
        parseValue(SkinJson.parse(text))
    } catch (_: SkinError) {
        null
    }

    private class Counter { var shapes = 0 }

    @Suppress("UNCHECKED_CAST")
    private fun parseValue(raw: Any?): Skin? {
        val s = raw as? Map<String, Any?> ?: return null
        val id = s["id"] as? String ?: return null
        if (!ID.matches(id)) return null
        val name = s["name"] as? String ?: return null
        if (name.isEmpty() || name.length > 40) return null
        val shapesRaw = s["shapes"] as? List<Any?> ?: return null
        val counter = Counter()
        val vars = ArrayList<Pair<String, Num>>()
        for ((n, v) in (s["vars"] as? Map<String, Any?>) ?: emptyMap()) {
            if (!NAME.matches(n)) return null
            vars.add(n to formula(v, "vars.$n"))
        }
        val names = LinkedHashMap<String, String>()
        for ((lang, text) in (s["names"] as? Map<String, Any?>) ?: emptyMap()) {
            if (text is String && text.isNotEmpty() && text.length <= 40) names[lang] = text
        }
        val bodyRaw = s["body"] as? List<Any?>
        val body = if (bodyRaw != null && bodyRaw.size == 2) color(bodyRaw[0]) to color(bodyRaw[1]) else null
        val glow = if (s.containsKey("glow")) color(s["glow"]) else null
        val look = (s["lookRange"] as? Double)?.takeIf { it.isFinite() }?.coerceIn(0.1, 1.0) ?: 1.0
        return Skin(
            id = id,
            name = name,
            names = names,
            kind = if (s["kind"] == "face") Kind.FACE else Kind.HAT,
            layer = if (s["layer"] == "behind") Layer.BEHIND else Layer.FRONT,
            body = body,
            glow = glow,
            lookRange = look,
            vars = vars,
            shapes = shapesRaw.map { shape(it, counter) },
        )
    }

    private fun isNum(v: Any?) = (v is Double && v.isFinite()) || (v is String && v.length <= SkinFormula.MAX_FORMULA)

    private fun formula(v: Any?, what: String): Num {
        if (!isNum(v)) throw SkinError("$what: not a number or a formula")
        return if (v is String) Num.Expr(v, SkinFormula.compile(v)) else Num.Const(v as Double)
    }

    /** A colour the browser reads and Android's [Css] can too (the shipped skins use #rrggbb and rgba(...)). */
    private fun color(v: Any?): String {
        if (v !is String || !COLOR.matches(v)) throw SkinError("not a colour")
        try { Css.parse(v) } catch (_: Exception) { throw SkinError("not a colour Android reads: $v") }
        return v
    }

    private fun point(p: Any?, what: String): Pair<Num, Num> {
        if (p !is List<*> || p.size != 2) throw SkinError("$what: [x, y]")
        return formula(p[0], what) to formula(p[1], what)
    }

    @Suppress("UNCHECKED_CAST")
    private fun fill(v: Any?): Fill {
        if (v is String) return Fill.Color(color(v))
        val g = v as? Map<String, Any?> ?: throw SkinError("fill: a colour or a gradient")
        val pair = g["gradient"] as? List<Any?>
        if (pair == null || pair.size != 2) throw SkinError("fill: a colour or a gradient")
        val from = point(g["from"], "gradient.from")
        val to = point(g["to"], "gradient.to")
        return Fill.Gradient(color(pair[0]), color(pair[1]), from.first, from.second, to.first, to.second)
    }

    @Suppress("UNCHECKED_CAST")
    private fun shape(raw: Any?, counter: Counter): Shape {
        if (++counter.shapes > MAX_SHAPES) throw SkinError("too many shapes")
        val s = raw as? Map<String, Any?> ?: throw SkinError("shape: an object")
        if (s["type"] == "repeat") {
            val inner = s["shapes"] as? List<Any?> ?: throw SkinError("repeat: shapes")
            val every = (s["every"] as? Double)?.takeIf { it >= 1 }?.toInt()
            val asName = (s["as"] as? String)?.takeIf { NAME.matches(it) } ?: "i"
            val vars = ((s["vars"] as? Map<String, Any?>) ?: emptyMap()).map { (n, v) ->
                if (!NAME.matches(n)) throw SkinError("repeat.vars: a name")
                n to formula(v, "repeat.vars.$n")
            }
            return Shape.Repeat(formula(s["count"], "repeat.count"), every, asName, vars, inner.map { shape(it, counter) })
        }
        val layer = when (s["layer"]) { "front" -> Layer.FRONT; "behind" -> Layer.BEHIND; "body" -> Layer.BODY; else -> null }
        val base = Base(
            whenPositive = if (s.containsKey("when")) formula(s["when"], "when") else null,
            fill = if (s.containsKey("fill")) fill(s["fill"]) else null,
            stroke = if (s.containsKey("stroke")) color(s["stroke"]) else null,
            lineWidth = if (s.containsKey("lineWidth")) formula(s["lineWidth"], "lineWidth") else null,
            layer = layer,
            follow = s["follow"] == true,
            clip = s["clip"] == true,
        )
        fun f(k: String) = formula(s[k], "${s["type"]}.$k")
        fun opt(k: String) = if (s.containsKey(k)) f(k) else null
        fun steps(max: Int) = (s["steps"] as? Double)?.let { floorToInt(it).coerceIn(4, max) }
        val geometry: Geometry = when (s["type"]) {
            "rect" -> Geometry.Rect(f("x"), f("y"), f("w"), f("h"), opt("r"))
            "ellipse" -> Geometry.Ellipse(f("x"), f("y"), f("w"), f("h"))
            "dome" -> Geometry.Dome(f("cx"), f("cy"), f("r"), f("base"))
            "heart" -> Geometry.Heart(f("x"), f("y"), f("size"))
            "band" -> Geometry.Band(f("x"), f("top"), f("bottom"), opt("from"), opt("to"), steps(48))
            "meridian" -> Geometry.Meridian(f("lon"), f("width"), opt("from"), opt("to"), steps(40))
            "poly" -> {
                val pts = s["points"] as? List<Any?>
                if (pts == null || pts.size < 3 || pts.size > 40) throw SkinError("poly: 3 to 40 points")
                Geometry.Poly(pts.map { point(it, "poly") })
            }
            else -> throw SkinError("unknown shape ${s["type"]}")
        }
        return Shape.Paint(base, geometry)
    }

    private fun floorToInt(d: Double) = Math.floor(d).toInt()
}
