package com.coucou.android.mochi.skin

import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/** The numbers a formula may use. */
internal typealias Env = Map<String, Double>
internal typealias Formula = (Env) -> Double

/**
 * The tiny arithmetic language of the skin files (windows/src/mochi/skins.ts, `compileFormula`): `+ - * /`, brackets, numbers,
 * variables and a short list of functions. It is parsed, never evaluated as code, and a formula that does not parse or names
 * something unknown is an error, so a broken or hostile file can at worst be refused.
 */
internal object SkinFormula {
    /** Mochi's head is a superellipse with this exponent (outfits: EXP). */
    private const val HEAD_EXP = 2.7
    const val MAX_FORMULA = 200

    private val tokenizer = Regex("""\d+\.?\d*|\.\d+|[A-Za-z_]\w*|[-+*/(),]|\S""")
    private val cache = HashMap<String, Formula>()

    /** `head(u)`: how high Mochi's head reaches at a fraction u of its half width (1 in the middle, 0 at the sides). */
    private fun head(u: Double) = max(0.0, 1 - min(1.0, abs(u)).pow(HEAD_EXP)).pow(1 / HEAD_EXP)

    // JavaScript's Math functions with a missing argument give NaN (and Math.min() with none gives Infinity): kept the same.
    private val functions: Map<String, (List<Double>) -> Double> = mapOf(
        "sin" to { a -> sin(a.firstOrNull() ?: Double.NaN) },
        "cos" to { a -> cos(a.firstOrNull() ?: Double.NaN) },
        "abs" to { a -> abs(a.firstOrNull() ?: Double.NaN) },
        "floor" to { a -> floor(a.firstOrNull() ?: Double.NaN) },
        "round" to { a -> floor((a.firstOrNull() ?: Double.NaN) + 0.5) }, // JavaScript rounds halves up
        "min" to { a -> a.fold(Double.POSITIVE_INFINITY) { x, y -> min(x, y) } },
        "max" to { a -> a.fold(Double.NEGATIVE_INFINITY) { x, y -> max(x, y) } },
        "sqrt" to { a -> sqrt(a.firstOrNull() ?: Double.NaN) },
        "pow" to { a -> if (a.size < 2) Double.NaN else a[0].pow(a[1]) },
        "head" to { a -> head(a.firstOrNull() ?: 0.0) },
    )

    @Synchronized
    fun compile(source: String): Formula {
        cache[source]?.let { return it }
        if (source.length > MAX_FORMULA) throw SkinError("formula too long")
        val f = Parser(tokenizer.findAll(source).map { it.value }.toList()).parse()
        cache[source] = f
        return f
    }

    private class Parser(val tokens: List<String>) {
        var pos = 0
        fun peek(): String? = tokens.getOrNull(pos)
        fun take(want: String? = null): String? {
            val t = tokens.getOrNull(pos++)
            if (want != null && t != want) throw SkinError("expected $want")
            return t
        }

        fun parse(): Formula {
            val out = expression()
            if (pos < tokens.size) throw SkinError("unexpected ${tokens[pos]}")
            return out
        }

        fun expression(): Formula {
            var left = term()
            while (peek() == "+" || peek() == "-") {
                val op = take()
                val l = left
                val r = term()
                left = if (op == "+") { e -> l(e) + r(e) } else { e -> l(e) - r(e) }
            }
            return left
        }

        fun term(): Formula {
            var left = unary()
            while (peek() == "*" || peek() == "/") {
                val op = take()
                val l = left
                val r = unary()
                left = if (op == "*") { e -> l(e) * r(e) } else { e -> l(e) / r(e) }
            }
            return left
        }

        fun unary(): Formula {
            if (peek() == "-") {
                take()
                val inner = unary()
                return { e -> -inner(e) }
            }
            return primary()
        }

        fun primary(): Formula {
            val t = take() ?: throw SkinError("unexpected end")
            if (t == "(") {
                val inner = expression()
                take(")")
                return inner
            }
            if (t[0] == '.' || t[0] in '0'..'9') {
                val n = t.toDoubleOrNull()?.takeIf { it.isFinite() } ?: throw SkinError("bad number $t")
                return { _ -> n }
            }
            if (t[0] == '_' || t[0] in 'A'..'Z' || t[0] in 'a'..'z') {
                if (peek() == "(") {
                    val fn = functions[t] ?: throw SkinError("unknown function $t")
                    take("(")
                    val args = ArrayList<Formula>()
                    if (peek() != ")") {
                        args.add(expression())
                        while (peek() == ",") { take(); args.add(expression()) }
                    }
                    take(")")
                    return { e -> fn(args.map { it(e) }) }
                }
                return { e -> e[t] ?: throw SkinError("unknown variable $t") }
            }
            throw SkinError("unexpected $t")
        }
    }
}
