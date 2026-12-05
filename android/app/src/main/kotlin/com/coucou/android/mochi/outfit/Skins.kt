package com.coucou.android.mochi.outfit

import android.content.res.AssetManager
import com.coucou.android.core.Ease
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.round
import kotlin.math.sign
import kotlin.math.sin
import kotlin.math.sqrt
import org.json.JSONArray
import org.json.JSONObject

/**
 * Pure Kotlin port of `windows/src/mochi/skins.ts`:
 * parses bundled JSON skins safely (arithmetic formulas with no eval, strict bounds checks)
 * and renders behind/body/front layers + Wardrobe icon previews onto [Ctx2D].
 */
object Skins {
    const val SKIN_PREFIX = "skin:"
    private const val HEAD_EXP = 2.7
    private const val MAX_FORMULA = 200
    private const val MAX_SHAPES = 120
    private const val MAX_REPEAT = 60
    private const val MIN_R = 5.0
    private const val EYE_REST_PITCH = -0.12

    val BUNDLED_IDS: List<String> = listOf(
        "alien", "angelWings", "apple", "bear", "blush", "bowTie", "cap", "cape",
        "cat", "dog", "duck", "ghost", "headphones", "heartsHeadband", "kiwi",
        "mustache", "orange", "pig", "robot", "scarf", "snowman", "strawberry",
        "strawHat", "topHat", "watermelon", "watermelonSlice",
    )

    private val COLOR_REGEX = Regex("""^(?:#[0-9a-fA-F]{3,8}|rgba?\(\s*[\d.]+\s*(?:,\s*[\d.]+\s*){2,3}\))$""")
    private val ID_REGEX = Regex("""^[A-Za-z0-9_-]{1,40}$""")
    private val VAR_REGEX = Regex("""^[A-Za-z_]\w*$""")
    private val TOKEN_REGEX = Regex("""\d+\.?\d*|\.\d+|[A-Za-z_]\w*|[-+*/(),]|\S""")
    private val HEAD_VAR_NAMES = setOf("R", "rx", "ry", "yaw", "pitch", "xs", "xShift", "dir")

    enum class SkinLayer(val key: String) {
        FRONT("front"), BEHIND("behind"), BODY("body");
        companion object {
            fun parse(raw: String?): SkinLayer? = entries.firstOrNull { it.key == raw }
        }
    }

    enum class SkinKind { HAT, FACE }

    sealed interface NumExpr {
        fun eval(env: Map<String, Double>): Double
        data class Const(val value: Double) : NumExpr {
            override fun eval(env: Map<String, Double>): Double = value
        }
        class Compiled(private val fn: (Map<String, Double>) -> Double) : NumExpr {
            override fun eval(env: Map<String, Double>): Double = fn(env)
        }
    }

    sealed interface SkinFill {
        data class SolidColor(val css: String) : SkinFill
        data class LinearGrad(
            val colors: Pair<String, String>,
            val from: Pair<NumExpr, NumExpr>,
            val to: Pair<NumExpr, NumExpr>,
        ) : SkinFill
    }

    data class ShapeStyle(
        val `when`: NumExpr? = null,
        val fill: SkinFill? = null,
        val stroke: String? = null,
        val lineWidth: NumExpr? = null,
        val layer: SkinLayer? = null,
        val follow: Boolean = false,
        val clip: Boolean = false,
    )

    sealed interface SkinShape {
        data class RectShape(val style: ShapeStyle, val x: NumExpr, val y: NumExpr, val w: NumExpr, val h: NumExpr, val r: NumExpr?) : SkinShape
        data class EllipseShape(val style: ShapeStyle, val x: NumExpr, val y: NumExpr, val w: NumExpr, val h: NumExpr) : SkinShape
        data class DomeShape(val style: ShapeStyle, val cx: NumExpr, val cy: NumExpr, val r: NumExpr, val base: NumExpr) : SkinShape
        data class HeartShape(val style: ShapeStyle, val x: NumExpr, val y: NumExpr, val size: NumExpr) : SkinShape
        data class PolyShape(val style: ShapeStyle, val points: List<Pair<NumExpr, NumExpr>>) : SkinShape
        data class BandShape(
            val style: ShapeStyle,
            val x: NumExpr,
            val top: NumExpr,
            val bottom: NumExpr,
            val from: NumExpr?,
            val to: NumExpr?,
            val steps: Int,
        ) : SkinShape
        data class MeridianShape(
            val style: ShapeStyle,
            val lon: NumExpr,
            val width: NumExpr,
            val from: NumExpr?,
            val to: NumExpr?,
            val steps: Int,
        ) : SkinShape
        data class RepeatShape(
            val count: NumExpr,
            val every: Int?,
            val asVar: String,
            val vars: List<Pair<String, NumExpr>>,
            val shapes: List<SkinShape>,
        ) : SkinShape
    }

    data class Skin(
        val id: String,
        val name: String,
        val names: Map<String, String>,
        val kind: SkinKind,
        val layer: SkinLayer,
        val body: Pair<String, String>?,
        val glow: String?,
        val lookRange: Double,
        val vars: List<Pair<String, NumExpr>>,
        val shapes: List<SkinShape>,
    )

    data class SkinState(val presence: Double, val morph: Double)

    private class CompiledFormula(val fn: (Map<String, Double>) -> Double, val refs: Set<String>)
    private val formulaCache = ConcurrentHashMap<String, CompiledFormula>()
    private val bundled = LinkedHashMap<String, Skin>()
    @Volatile private var loaded = false

    @Synchronized
    fun init(assets: AssetManager) {
        val next = LinkedHashMap<String, Skin>()
        for (id in BUNDLED_IDS) {
            runCatching {
                assets.open("skins/$id.json").bufferedReader().use { it.readText() }
            }.getOrNull()?.let { text ->
                parseJson(text)?.let { skin -> next[skin.id] = skin }
            }
        }
        if (next.isNotEmpty()) {
            bundled.clear()
            bundled.putAll(next)
            loaded = true
        }
    }

    /** Fallback loader for JVM unit tests (reads from classpath resources or `src/main/assets/skins`). */
    @Synchronized
    fun ensureLoaded() {
        if (loaded && bundled.isNotEmpty()) return
        val next = LinkedHashMap<String, Skin>()
        val loader = Skins::class.java.classLoader
        for (id in BUNDLED_IDS) {
            val stream = loader?.getResourceAsStream("skins/$id.json")
            val text = if (stream != null) {
                stream.bufferedReader().use { it.readText() }
            } else {
                val candidates = listOf(
                    File("src/main/assets/skins/$id.json"),
                    File("app/src/main/assets/skins/$id.json"),
                )
                candidates.firstOrNull { it.isFile }?.readText()
            }
            if (text != null) {
                parseJson(text)?.let { skin -> next[skin.id] = skin }
            }
        }
        bundled.clear()
        bundled.putAll(next)
        loaded = true
    }

    fun isSkinSyntax(raw: String?): Boolean =
        raw != null && raw.startsWith(SKIN_PREFIX) && ID_REGEX.matches(raw.removePrefix(SKIN_PREFIX))

    fun isSkinSelection(raw: String?): Boolean {
        ensureLoaded()
        return raw != null && raw.startsWith(SKIN_PREFIX) && skinFor(raw) != null
    }

    fun skinFor(outfit: String): Skin? {
        if (!outfit.startsWith(SKIN_PREFIX)) return null
        ensureLoaded()
        return bundled[outfit.removePrefix(SKIN_PREFIX)]
    }

    fun skinBody(outfit: String): Pair<String, String>? = skinFor(outfit)?.body

    fun skinSelections(): List<String> {
        ensureLoaded()
        return bundled.keys.sorted().map { SKIN_PREFIX + it }
    }

    fun labelFor(selection: String, languageTag: String = ""): String {
        val skin = skinFor(selection) ?: return selection
        if (languageTag.isNotEmpty()) {
            skin.names[languageTag]?.let { return it }
            val base = languageTag.substringBefore('-').substringBefore('_')
            skin.names[base]?.let { return it }
        }
        return skin.name
    }

    // ── Formula parser (arithmetic + trig + head(u)) ─────────────────────────────

    private class FormulaParser(private val tokens: List<String>) {
        private var pos = 0
        val referencedVars = LinkedHashSet<String>()
        private fun peek(): String? = tokens.getOrNull(pos)
        private fun take(want: String? = null): String {
            val t = tokens.getOrNull(pos++) ?: throw IllegalArgumentException("unexpected end")
            if (want != null && t != want) throw IllegalArgumentException("expected $want")
            return t
        }

        fun parse(): (Map<String, Double>) -> Double {
            val out = expression()
            if (pos < tokens.size) throw IllegalArgumentException("unexpected ${tokens[pos]}")
            return out
        }

        private fun expression(): (Map<String, Double>) -> Double {
            var left = term()
            while (peek() == "+" || peek() == "-") {
                val op = take()
                val l = left
                val r = term()
                left = if (op == "+") { e -> l(e) + r(e) } else { e -> l(e) - r(e) }
            }
            return left
        }

        private fun term(): (Map<String, Double>) -> Double {
            var left = unary()
            while (peek() == "*" || peek() == "/") {
                val op = take()
                val l = left
                val r = unary()
                left = if (op == "*") { e -> l(e) * r(e) } else { e -> l(e) / r(e) }
            }
            return left
        }

        private fun unary(): (Map<String, Double>) -> Double {
            if (peek() == "-") {
                take()
                val inner = unary()
                return { e -> -inner(e) }
            }
            return primary()
        }

        private fun primary(): (Map<String, Double>) -> Double {
            val t = take()
            if (t == "(") {
                val inner = expression()
                take(")")
                return inner
            }
            if (t[0].isDigit() || t[0] == '.') {
                val n = t.toDoubleOrNull() ?: throw IllegalArgumentException("bad number $t")
                require(n.isFinite()) { "bad number $t" }
                return { _ -> n }
            }
            if (t[0].isLetter() || t[0] == '_') {
                if (peek() == "(") {
                    take("(")
                    val args = ArrayList<(Map<String, Double>) -> Double>()
                    if (peek() != ")") {
                        args.add(expression())
                        while (peek() == ",") {
                            take()
                            args.add(expression())
                        }
                    }
                    take(")")
                    return when (t) {
                        "sin" -> { e -> sin(arg0(args, e)) }
                        "cos" -> { e -> cos(arg0(args, e)) }
                        "abs" -> { e -> abs(arg0(args, e)) }
                        "floor" -> { e -> floor(arg0(args, e)) }
                        "round" -> { e -> round(arg0(args, e)) }
                        "sqrt" -> { e -> sqrt(arg0(args, e)) }
                        "min" -> { e -> args.minOfOrNull { it(e) } ?: Double.POSITIVE_INFINITY }
                        "max" -> { e -> args.maxOfOrNull { it(e) } ?: Double.NEGATIVE_INFINITY }
                        "pow" -> { e -> arg0(args, e).pow(argAt(args, 1, e)) }
                        "head" -> { e ->
                            val u = args.firstOrNull()?.invoke(e) ?: 0.0
                            max(0.0, 1.0 - min(1.0, abs(u)).pow(HEAD_EXP)).pow(1.0 / HEAD_EXP)
                        }
                        else -> throw IllegalArgumentException("unknown function $t")
                    }
                }
                referencedVars.add(t)
                return { e -> e[t] ?: throw IllegalArgumentException("unknown variable $t") }
            }
            throw IllegalArgumentException("unexpected $t")
        }
    }

    fun compileFormula(source: String, allowedVars: Set<String>? = null): (Map<String, Double>) -> Double {
        val compiled = formulaCache.getOrPut(source) {
            require(source.length <= MAX_FORMULA) { "formula too long" }
            val tokens = TOKEN_REGEX.findAll(source).map { it.value }.toList()
            val parser = FormulaParser(tokens)
            CompiledFormula(parser.parse(), parser.referencedVars)
        }
        if (allowedVars != null) {
            for (v in compiled.refs) require(v in allowedVars) { "unknown variable $v" }
        }
        return compiled.fn
    }

    private fun arg0(args: List<(Map<String, Double>) -> Double>, e: Map<String, Double>): Double =
        if (args.isEmpty()) Double.NaN else args[0](e)

    private fun argAt(args: List<(Map<String, Double>) -> Double>, idx: Int, e: Map<String, Double>): Double =
        if (idx >= args.size) Double.NaN else args[idx](e)

    private fun num(expr: NumExpr?, env: Map<String, Double>, fallback: Double = 0.0): Double {
        if (expr == null) return fallback
        val v = expr.eval(env)
        return if (v.isFinite()) v else fallback
    }

    // ── JSON validation & parsing ────────────────────────────────────────────────

    fun parseJson(rawJson: String): Skin? = try {
        parseObject(JSONObject(rawJson))
    } catch (_: Exception) {
        null
    }

    fun parseObject(o: JSONObject): Skin? {
        return try {
        val id = o.optString("id", "")
        if (!ID_REGEX.matches(id)) null
        else {
            val name = o.optString("name", "")
            if (name.isEmpty() || name.length > 40) null
            else {
                val shapesArr = o.optJSONArray("shapes") ?: return null
                val counter = intArrayOf(0)
                val varsObj = o.optJSONObject("vars")
                val scopeVars = HEAD_VAR_NAMES.toMutableSet()
                if (varsObj != null) {
                    val keyIt = varsObj.keys()
                    while (keyIt.hasNext()) {
                        val k = keyIt.next()
                        if (!VAR_REGEX.matches(k)) return null
                        scopeVars.add(k)
                    }
                }
                val vars = ArrayList<Pair<String, NumExpr>>()
                varsObj?.let { vo ->
                    val keys = vo.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        vars.add(k to checkNum(vo.opt(k), "vars.$k", scopeVars))
                    }
                }
                val names = LinkedHashMap<String, String>()
                o.optJSONObject("names")?.let { no ->
                    val keys = no.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        val v = no.optString(k, "")
                        if (v.isNotEmpty() && v.length <= 40) names[k] = v
                    }
                }
                val body = o.optJSONArray("body")?.let { b ->
                    if (b.length() != 2) return null
                    checkColor(b.opt(0), "body") to checkColor(b.opt(1), "body")
                }
                val glow = if (o.has("glow") && !o.isNull("glow")) checkColor(o.opt("glow"), "glow") else null
                val lookRaw = if (o.has("lookRange") && !o.isNull("lookRange")) o.optDouble("lookRange", 1.0) else 1.0
                val lookRange = if (lookRaw.isFinite()) lookRaw.coerceIn(0.1, 1.0) else 1.0
                val shapes = (0 until shapesArr.length()).map { i -> parseShape(shapesArr.opt(i), counter, scopeVars) }
                Skin(
                    id = id,
                    name = name,
                    names = names,
                    kind = if (o.optString("kind") == "face") SkinKind.FACE else SkinKind.HAT,
                    layer = if (o.optString("layer") == "behind") SkinLayer.BEHIND else SkinLayer.FRONT,
                    body = body,
                    glow = glow,
                    lookRange = lookRange,
                    vars = vars,
                    shapes = shapes,
                )
            }
        }
        } catch (_: Exception) {
            null
        }
    }

    private fun checkNum(v: Any?, what: String, allowedVars: Set<String>): NumExpr = when (v) {
        is Number -> {
            val d = v.toDouble()
            require(d.isFinite()) { "$what: non-finite" }
            NumExpr.Const(d)
        }
        is String -> {
            require(v.length <= MAX_FORMULA) { "$what: formula too long" }
            NumExpr.Compiled(compileFormula(v, allowedVars))
        }
        else -> throw IllegalArgumentException("$what: not a number or formula")
    }

    private fun checkColor(v: Any?, what: String): String {
        val s = v as? String ?: throw IllegalArgumentException("$what: not a colour")
        require(COLOR_REGEX.matches(s)) { "$what: not a colour" }
        Css.parse(s)
        return s
    }

    private fun checkFill(v: Any?, allowedVars: Set<String>): SkinFill {
        if (v is String) return SkinFill.SolidColor(checkColor(v, "fill"))
        val g = v as? JSONObject ?: throw IllegalArgumentException("fill: not color or gradient")
        val colors = g.optJSONArray("gradient") ?: throw IllegalArgumentException("fill: missing gradient")
        require(colors.length() == 2) { "fill: need 2 gradient stops" }
        val from = point(g.optJSONArray("from"), "gradient.from", allowedVars)
        val to = point(g.optJSONArray("to"), "gradient.to", allowedVars)
        return SkinFill.LinearGrad(
            colors = checkColor(colors.opt(0), "gradient") to checkColor(colors.opt(1), "gradient"),
            from = from,
            to = to,
        )
    }

    private fun point(arr: JSONArray?, what: String, allowedVars: Set<String>): Pair<NumExpr, NumExpr> {
        require(arr != null && arr.length() == 2) { "$what: [x, y]" }
        return checkNum(arr.opt(0), what, allowedVars) to checkNum(arr.opt(1), what, allowedVars)
    }

    private fun parseShape(raw: Any?, counter: IntArray, allowedVars: Set<String>): SkinShape {
        require(++counter[0] <= MAX_SHAPES) { "too many shapes" }
        val s = raw as? JSONObject ?: throw IllegalArgumentException("shape: an object")
        val type = s.optString("type", "")
        if (type == "repeat") {
            val childArr = s.optJSONArray("shapes") ?: throw IllegalArgumentException("repeat: shapes")
            val asVar = s.optString("as", "i").let { if (VAR_REGEX.matches(it)) it else "i" }
            val everyNum = if (s.has("every") && !s.isNull("every")) {
                val e = s.optDouble("every", 0.0)
                if (e.isFinite() && e >= 1.0) floor(e).toInt() else null
            } else null
            val repeatObj = s.optJSONObject("vars")
            val repeatScope = HashSet(allowedVars).apply {
                add(asVar)
                if (repeatObj != null) {
                    val keyIt = repeatObj.keys()
                    while (keyIt.hasNext()) {
                        val k = keyIt.next()
                        require(VAR_REGEX.matches(k)) { "repeat.vars: a name" }
                        add(k)
                    }
                }
            }
            val vars = ArrayList<Pair<String, NumExpr>>()
            repeatObj?.let { vo ->
                val keys = vo.keys()
                while (keys.hasNext()) {
                    val k = keys.next()
                    vars.add(k to checkNum(vo.opt(k), "repeat.vars.$k", repeatScope))
                }
            }
            val children = (0 until childArr.length()).map { i -> parseShape(childArr.opt(i), counter, repeatScope) }
            return SkinShape.RepeatShape(checkNum(s.opt("count"), "repeat.count", allowedVars), everyNum, asVar, vars, children)
        }

        val shapeVars = if (type == "band") allowedVars + "u" else allowedVars
        val style = ShapeStyle(
            `when` = if (s.has("when") && !s.isNull("when")) checkNum(s.opt("when"), "when", allowedVars) else null,
            fill = if (s.has("fill") && !s.isNull("fill")) checkFill(s.opt("fill"), shapeVars) else null,
            stroke = if (s.has("stroke") && !s.isNull("stroke")) checkColor(s.opt("stroke"), "stroke") else null,
            lineWidth = if (s.has("lineWidth") && !s.isNull("lineWidth")) checkNum(s.opt("lineWidth"), "lineWidth", shapeVars) else null,
            layer = SkinLayer.parse(if (s.has("layer") && !s.isNull("layer")) s.optString("layer") else null),
            follow = s.optBoolean("follow", false),
            clip = s.optBoolean("clip", false),
        )
        fun f(k: String) = checkNum(s.opt(k), "$type.$k", shapeVars)

        return when (type) {
            "rect" -> SkinShape.RectShape(
                style, f("x"), f("y"), f("w"), f("h"),
                if (s.has("r") && !s.isNull("r")) f("r") else null,
            )
            "ellipse" -> SkinShape.EllipseShape(style, f("x"), f("y"), f("w"), f("h"))
            "dome" -> SkinShape.DomeShape(style, f("cx"), f("cy"), f("r"), f("base"))
            "heart" -> SkinShape.HeartShape(style, f("x"), f("y"), f("size"))
            "band" -> SkinShape.BandShape(
                style = style,
                x = f("x"),
                top = f("top"),
                bottom = f("bottom"),
                from = if (s.has("from") && !s.isNull("from")) f("from") else null,
                to = if (s.has("to") && !s.isNull("to")) f("to") else null,
                steps = if (s.has("steps") && !s.isNull("steps")) s.optInt("steps", 24).coerceIn(4, 48) else 24,
            )
            "meridian" -> SkinShape.MeridianShape(
                style = style,
                lon = f("lon"),
                width = f("width"),
                from = if (s.has("from") && !s.isNull("from")) f("from") else null,
                to = if (s.has("to") && !s.isNull("to")) f("to") else null,
                steps = if (s.has("steps") && !s.isNull("steps")) s.optInt("steps", 16).coerceIn(4, 40) else 16,
            )
            "poly" -> {
                val pts = s.optJSONArray("points") ?: throw IllegalArgumentException("poly: points")
                require(pts.length() in 3..40) { "poly: 3 to 40 points" }
                val list = (0 until pts.length()).map { i -> point(pts.optJSONArray(i), "poly", shapeVars) }
                SkinShape.PolyShape(style, list)
            }
            else -> throw IllegalArgumentException("unknown shape $type")
        }
    }

    // ── Drawing ──────────────────────────────────────────────────────────────────

    private fun headVars(h: Head): MutableMap<String, Double> = HashMap<String, Double>(16).apply {
        put("R", h.R)
        put("rx", h.rx)
        put("ry", h.ry)
        put("yaw", h.yaw)
        put("pitch", h.pitch)
        put("xs", cos(h.yaw))
        put("xShift", sin(h.yaw) * h.rx * 0.28)
        put("dir", if (h.yaw >= 0) 1.0 else -1.0)
    }

    private fun fillStyle(ctx: Ctx2D, fill: SkinFill, env: Map<String, Double>): Style = when (fill) {
        is SkinFill.SolidColor -> Solid(Css.parse(fill.css))
        is SkinFill.LinearGrad -> ctx.createLinearGradient(
            num(fill.from.first, env),
            num(fill.from.second, env),
            num(fill.to.first, env),
            num(fill.to.second, env),
            listOf(0.0 to fill.colors.first, 1.0 to fill.colors.second),
        )
    }

    private fun heart(ctx: Ctx2D, x: Double, y: Double, s: Double) {
        ctx.save()
        ctx.translate(x, y)
        ctx.beginPath()
        ctx.moveTo(0.0, s * 0.38)
        ctx.bezierCurveTo(-s * 1.05, -s * 0.15, -s * 0.5, -s * 0.95, 0.0, -s * 0.38)
        ctx.bezierCurveTo(s * 0.5, -s * 0.95, s * 1.05, -s * 0.15, 0.0, s * 0.38)
        ctx.closePath()
    }

    private fun followEyes(ctx: Ctx2D, env: Map<String, Double>) {
        val pitch = env.getValue("pitch")
        val ry = env.getValue("ry")
        val eyePitch = EYE_REST_PITCH + pitch
        val dy = -ry * sin(eyePitch) - ry * sin(-EYE_REST_PITCH)
        val sx = max(0.18, cos(eyePitch)) / cos(EYE_REST_PITCH)
        ctx.translate(0.0, dy)
        ctx.scale(sx, 1.0)
    }

    private fun clipToBody(ctx: Ctx2D, env: Map<String, Double>) {
        val rx = env.getValue("rx")
        val ry = env.getValue("ry")
        ctx.beginPath()
        for (i in 0..64) {
            val a = (i / 64.0) * PI * 2
            val c = cos(a)
            val s = sin(a)
            val x = rx * sign(c) * abs(c).pow(2.0 / HEAD_EXP)
            val y = ry * sign(s) * abs(s).pow(2.0 / HEAD_EXP)
            if (i == 0) ctx.moveTo(x, y) else ctx.lineTo(x, y)
        }
        ctx.closePath()
        ctx.clip()
    }

    private fun resolveVars(vars: List<Pair<String, NumExpr>>, env: MutableMap<String, Double>) {
        if (vars.isEmpty()) return
        val pending = ArrayList(vars)
        repeat(vars.size + 1) {
            if (pending.isEmpty()) return
            var progressed = false
            val it = pending.iterator()
            while (it.hasNext()) {
                val (name, expr) = it.next()
                val v = runCatching { expr.eval(env) }.getOrNull()
                if (v != null && v.isFinite()) {
                    env[name] = v
                    it.remove()
                    progressed = true
                }
            }
            if (!progressed) return
        }
    }

    private fun drawShapes(ctx: Ctx2D, shapes: List<SkinShape>, env: Map<String, Double>, layer: SkinLayer, skinLayer: SkinLayer) {
        for (shape in shapes) {
            if (shape is SkinShape.RepeatShape) {
                val count = floor(num(shape.count, env)).toInt().coerceIn(0, MAX_REPEAT)
                for (i in 0 until count) {
                    if (shape.every != null && i % shape.every != 0) continue
                    val inner = HashMap(env)
                    inner[shape.asVar] = i.toDouble()
                    resolveVars(shape.vars, inner)
                    drawShapes(ctx, shape.shapes, inner, layer, skinLayer)
                }
                continue
            }
            val style = styleOf(shape)
            if ((style.layer ?: skinLayer) != layer) continue
            if (style.`when` != null && num(style.`when`, env, 0.0) <= 0.0) continue
            val onBody = layer == SkinLayer.BODY
            val clipped = onBody || style.clip
            var restoreInner = false
            if (clipped || style.follow) ctx.save()
            if (clipped) clipToBody(ctx, env)
            if (style.follow) followEyes(ctx, env)
            ctx.beginPath()
            when (shape) {
                is SkinShape.RectShape -> {
                    val x = num(shape.x, env)
                    val y = num(shape.y, env)
                    val w = num(shape.w, env)
                    val h = num(shape.h, env)
                    val r = max(0.0, num(shape.r, env))
                    if (r > 0.0) ctx.roundRect(x, y, w, h, r) else ctx.rect(x, y, w, h)
                }
                is SkinShape.EllipseShape -> {
                    val x = num(shape.x, env)
                    val y = num(shape.y, env)
                    val w = num(shape.w, env)
                    val h = num(shape.h, env)
                    ctx.ellipse(x + w / 2, y + h / 2, abs(w / 2), abs(h / 2), 0.0, 0.0, PI * 2)
                }
                is SkinShape.DomeShape -> {
                    val cx = num(shape.cx, env)
                    val cy = num(shape.cy, env)
                    val r = num(shape.r, env)
                    val base = num(shape.base, env)
                    ctx.arc(cx, cy, abs(r), PI, 0.0, anticlockwise = false)
                    ctx.lineTo(cx + r, base)
                    ctx.lineTo(cx - r, base)
                    ctx.closePath()
                }
                is SkinShape.HeartShape -> {
                    heart(ctx, num(shape.x, env), num(shape.y, env), num(shape.size, env))
                    restoreInner = true
                }
                is SkinShape.BandShape -> {
                    val steps = shape.steps
                    val from = num(shape.from, env, -1.0)
                    val to = num(shape.to, env, 1.0)
                    val e = HashMap(env)
                    for (i in 0..steps) {
                        e["u"] = from + ((to - from) * i) / steps
                        val x = num(shape.x, e)
                        val y = num(shape.top, e)
                        if (i == 0) ctx.moveTo(x, y) else ctx.lineTo(x, y)
                    }
                    for (i in steps downTo 0) {
                        e["u"] = from + ((to - from) * i) / steps
                        ctx.lineTo(num(shape.x, e), num(shape.bottom, e))
                    }
                    ctx.closePath()
                }
                is SkinShape.MeridianShape -> {
                    val lon = num(shape.lon, env)
                    val yaw = env.getValue("yaw")
                    if (cos(lon + yaw) >= -0.05) {
                        val w = abs(num(shape.width, env, 0.1))
                        val from = num(shape.from, env, -0.97)
                        val to = num(shape.to, env, 0.97)
                        val steps = shape.steps
                        val rx = env.getValue("rx")
                        val ry = env.getValue("ry")
                        fun edge(a: Double, v: Double): Pair<Double, Double> {
                            val th = (a + yaw).coerceIn(-PI / 2, PI / 2)
                            val ring = max(0.0, 1.0 - min(1.0, abs(v)).pow(HEAD_EXP)).pow(1.0 / HEAD_EXP)
                            return rx * ring * sin(th) to ry * v
                        }
                        for (i in 0..steps) {
                            val (x, y) = edge(lon - w, from + ((to - from) * i) / steps)
                            if (i == 0) ctx.moveTo(x, y) else ctx.lineTo(x, y)
                        }
                        for (i in steps downTo 0) {
                            val (x, y) = edge(lon + w, from + ((to - from) * i) / steps)
                            ctx.lineTo(x, y)
                        }
                        ctx.closePath()
                    }
                }
                is SkinShape.PolyShape -> {
                    shape.points.forEachIndexed { idx, (px, py) ->
                        val x = num(px, env)
                        val y = num(py, env)
                        if (idx == 0) ctx.moveTo(x, y) else ctx.lineTo(x, y)
                    }
                    ctx.closePath()
                }
                is SkinShape.RepeatShape -> Unit
            }
            if (style.fill != null) {
                ctx.fillStyle = fillStyle(ctx, style.fill, env)
                ctx.fill()
            }
            if (style.stroke != null) {
                ctx.strokeStyle(style.stroke)
                ctx.lineWidth = num(style.lineWidth, env, 1.0)
                ctx.stroke()
            }
            if (restoreInner) ctx.restore()
            if (clipped || style.follow) ctx.restore()
        }
    }

    private fun styleOf(shape: SkinShape): ShapeStyle = when (shape) {
        is SkinShape.RectShape -> shape.style
        is SkinShape.EllipseShape -> shape.style
        is SkinShape.DomeShape -> shape.style
        is SkinShape.HeartShape -> shape.style
        is SkinShape.PolyShape -> shape.style
        is SkinShape.BandShape -> shape.style
        is SkinShape.MeridianShape -> shape.style
        is SkinShape.RepeatShape -> throw IllegalStateException("repeat has no style")
    }

    fun drawSkin(ctx: Ctx2D, skin: Skin, h: Head, st: SkinState, layer: SkinLayer) {
        if (h.R < MIN_R) return
        val morphFade = 1.0 - ((st.morph - 0.3) / 0.2).coerceIn(0.0, 1.0)
        val alpha = morphFade * min(1.0, st.presence * 2.5)
        if (alpha <= 0.005) return

        val env = headVars(h)
        try {
            resolveVars(skin.vars, env)
        } catch (_: Exception) {
            return
        }

        ctx.withLayer(alpha) { c ->
            if (skin.kind == SkinKind.HAT) {
                val posP = Ease.back(st.presence)
                val hatScale = 0.85 + 0.15 * posP
                c.translate(0.0, -(1 - posP) * h.ry)
                c.scale(hatScale, hatScale)
            } else if (layer != SkinLayer.BODY) {
                c.translate(0.0, (1 - st.presence) * 0.25 * h.ry)
            }
            try {
                drawShapes(c, skin.shapes, env, layer, skin.layer)
            } catch (_: Exception) {
                // Unknown variable in shape formula: skip frame cleanly.
            }
        }
    }

    fun drawSkinIcon(ctx: Ctx2D, size: Double, skin: Skin) {
        val r = size * 0.32
        val h = Head(r, r * 1.14, r * 0.88, 0.0, 0.0, 0.0, 0.0)
        val st = SkinState(1.0, 0.0)
        ctx.save()
        ctx.translate(size / 2, size * 0.60)
        drawSkin(ctx, skin, h, st, SkinLayer.BEHIND)
        ctx.fillStyle = ctx.lin(
            h.rx * 0.7, -h.ry * 0.85, -h.rx * 0.8, h.ry * 0.9,
            listOf(0.0 to (skin.body?.first ?: "rgb(237,237,239)"), 1.0 to (skin.body?.second ?: "rgb(196,197,202)")),
        )
        ctx.beginPath()
        ctx.ellipse(0.0, 0.0, h.rx, h.ry, 0.0, 0.0, PI * 2)
        ctx.fill()
        drawSkin(ctx, skin, h, st, SkinLayer.BODY)
        ctx.fillStyle("rgb(26,20,18)")
        for (side in intArrayOf(-1, 1)) {
            ctx.beginPath()
            ctx.ellipse(side * h.rx * 0.37, h.ry * 0.12, r * 0.12, r * 0.17, 0.0, 0.0, PI * 2)
            ctx.fill()
        }
        drawSkin(ctx, skin, h, st, SkinLayer.FRONT)
        ctx.restore()
    }
}
