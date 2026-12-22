package com.coucou.android.mochi.skin

/**
 * A small JSON reader that keeps the order of an object's keys. A skin's `vars` are evaluated in the order the file lists them (a
 * later one may use an earlier one), and `org.json` on the JVM does not keep that order, so the skin files are read here.
 *
 * Objects come out as [LinkedHashMap], arrays as [List], numbers as [Double], and `null` as [Null]. Anything that is not valid JSON
 * is a [SkinError]: a skin file that does not parse is simply not used.
 */
internal object SkinJson {
    /** JSON `null`, kept apart from "the key is missing" (the TypeScript reader tells `null` from `undefined`). */
    object Null

    fun parse(text: String): Any {
        val r = Reader(text)
        val v = r.value()
        r.skipSpace()
        if (!r.done()) throw SkinError("trailing text")
        return v
    }

    private class Reader(val s: String) {
        var i = 0
        fun done() = i >= s.length
        fun skipSpace() { while (i < s.length && (s[i] == ' ' || s[i] == '\n' || s[i] == '\r' || s[i] == '\t')) i++ }

        fun value(): Any {
            skipSpace()
            if (done()) throw SkinError("unexpected end")
            return when (val c = s[i]) {
                '{' -> obj()
                '[' -> arr()
                '"' -> str()
                't' -> word("true", true)
                'f' -> word("false", false)
                'n' -> word("null", Null)
                else -> if (c == '-' || c in '0'..'9') num() else throw SkinError("unexpected $c")
            }
        }

        fun word(w: String, v: Any): Any {
            if (!s.startsWith(w, i)) throw SkinError("bad word")
            i += w.length
            return v
        }

        fun num(): Double {
            val start = i
            if (s[i] == '-') i++
            while (i < s.length && (s[i] in '0'..'9' || s[i] == '.' || s[i] == 'e' || s[i] == 'E' || s[i] == '+' || s[i] == '-')) i++
            return s.substring(start, i).toDoubleOrNull() ?: throw SkinError("bad number")
        }

        fun str(): String {
            i++ // the opening quote
            val b = StringBuilder()
            while (true) {
                if (done()) throw SkinError("unterminated string")
                val c = s[i++]
                when (c) {
                    '"' -> return b.toString()
                    '\\' -> {
                        if (done()) throw SkinError("bad escape")
                        when (val e = s[i++]) {
                            '"' -> b.append('"'); '\\' -> b.append('\\'); '/' -> b.append('/')
                            'b' -> b.append('\b'); 'f' -> b.append('\u000C'); 'n' -> b.append('\n'); 'r' -> b.append('\r'); 't' -> b.append('\t')
                            'u' -> {
                                if (i + 4 > s.length) throw SkinError("bad escape")
                                b.append(s.substring(i, i + 4).toIntOrNull(16)?.toChar() ?: throw SkinError("bad escape"))
                                i += 4
                            }
                            else -> throw SkinError("bad escape $e")
                        }
                    }
                    else -> b.append(c)
                }
            }
        }

        fun arr(): List<Any> {
            i++
            val out = ArrayList<Any>()
            skipSpace()
            if (!done() && s[i] == ']') { i++; return out }
            while (true) {
                out.add(value())
                skipSpace()
                if (done()) throw SkinError("unterminated array")
                when (s[i++]) {
                    ',' -> continue
                    ']' -> return out
                    else -> throw SkinError("bad array")
                }
            }
        }

        fun obj(): Map<String, Any> {
            i++
            val out = LinkedHashMap<String, Any>()
            skipSpace()
            if (!done() && s[i] == '}') { i++; return out }
            while (true) {
                skipSpace()
                if (done() || s[i] != '"') throw SkinError("bad key")
                val k = str()
                skipSpace()
                if (done() || s[i++] != ':') throw SkinError("missing colon")
                out[k] = value() // a repeated key keeps its first place, like a JavaScript object
                skipSpace()
                if (done()) throw SkinError("unterminated object")
                when (s[i++]) {
                    ',' -> continue
                    '}' -> return out
                    else -> throw SkinError("bad object")
                }
            }
        }
    }
}

/** Anything wrong with a skin file or one of its formulas: the file is refused, or the frame draws nothing. */
internal class SkinError(message: String) : Exception(message)
