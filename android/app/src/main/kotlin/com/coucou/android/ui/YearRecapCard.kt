package com.coucou.android.ui

import android.content.Context
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import com.coucou.android.R
import com.coucou.android.core.Spacing
import com.coucou.android.core.TypeScale
import com.coucou.android.core.YearTotals
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

/** The words of the year's recap, in the app's language: the greeting, the title, one label and value per stat, and the start date. */
class YearRecapWords(val greeting: String, val title: String, val rows: List<Pair<String, String>>, val since: String) {
    /** One line per stat, for the island (it shows plain text). */
    fun lines(): List<String> = rows.map { (label, value) -> "$label: $value" } + since
}

/**
 * Builds [YearRecapWords] from the totals: counts and the agent's name only. [nameOf] turns a pill id into the name the user knows.
 * Nothing here is read from a command, a path or a message: the phone never kept any.
 */
fun yearRecapWords(context: Context, t: YearTotals, nameOf: (String) -> String): YearRecapWords {
    val rows = ArrayList<Pair<String, String>>()
    rows += context.getString(R.string.ny_finished) to t.finished.toString()
    rows += context.getString(R.string.recap_permissions) to context.getString(R.string.recap_allowed_denied, t.allowed, t.denied)
    t.topAgent()?.let { rows += context.getString(R.string.recap_top_agent) to nameOf(it) }
    val date = DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).format(t.since)
    return YearRecapWords(
        greeting = context.getString(R.string.ny_happy),
        title = context.getString(R.string.ny_title, t.year),
        rows = rows,
        since = context.getString(R.string.ny_since, date),
    )
}

/**
 * The year's recap inside the app, on Home, when the island is not on. A greeting, the totals, the day counting started, and one
 * Close: closed once, it never comes back for that year. TalkBack reads each stat as "label: value".
 */
@Composable
fun YearRecapCard(totals: YearTotals, nameOf: (String) -> String, onClose: () -> Unit) {
    val t = tokens()
    val context = LocalContext.current
    val words = remember(totals) { yearRecapWords(context, totals, nameOf) }
    Panel {
        Column(Modifier.fillMaxWidth().padding(Spacing.INSIDE.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(words.greeting, Modifier.semantics { heading() }, style = TypeScale.TITLE.style(t.text.c()))
                Text(words.title, style = TypeScale.HEADLINE.style(t.textDim.c()))
            }
            for ((label, value) in words.rows) {
                Row(Modifier.fillMaxWidth().semantics(mergeDescendants = true) { contentDescription = "$label: $value" }) {
                    Text(label, Modifier.weight(1f), style = TypeScale.BODY.style(t.textDim.c()))
                    Text(value, style = TypeScale.BODY.style(t.text.c()))
                }
            }
            Text(words.since, style = TypeScale.SECONDARY.style(t.textDim.c()))
            PillButton(stringResource(R.string.action_close), onClose, kind = PillKind.PRIMARY)
        }
    }
}
