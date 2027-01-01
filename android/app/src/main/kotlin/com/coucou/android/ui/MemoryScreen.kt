package com.coucou.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.coucou.android.R
import com.coucou.android.app.AppModel
import com.coucou.android.core.IconKind
import com.coucou.android.core.MemoryFlow
import com.coucou.android.core.MemoryProblem
import com.coucou.android.core.MemoryState
import com.coucou.android.core.Spacing
import com.coucou.android.core.TypeScale
import com.coucou.android.link.MemoryItem
import com.coucou.android.link.Protocol

/** The row on Home that opens the search; shown only while the computer offers `memory`. */
@Composable
fun MemoryRow(onClick: () -> Unit) {
    Panel {
        ListRow(
            stringResource(R.string.memory_title), hint = stringResource(R.string.memory_row_hint), onClick = onClick,
            trailing = { CoucouIcon(IconKind.CHEVRON, tint = tokens().textDim.c(), size = 20.dp) },
        )
    }
}

/**
 * "Search my memory": a few words are sent to the computer, which searches its own memory and sends back short results. The words and
 * the results live in this screen only: they are not saved, not logged and go when the screen closes. The screen is hidden from
 * screenshots (core/SecureScreens.kt) and says plainly that the memory stays on the computer.
 */
@Composable
fun MemoryScreen(model: AppModel, onBack: () -> Unit) {
    val t = tokens()
    // Plain remember, not the saved-state variant: what was typed is not put in the saved instance state.
    var query by remember { mutableStateOf("") }
    // Whatever closes the screen, the results are forgotten.
    DisposableEffect(Unit) { onDispose { model.memoryClear() } }
    val state = model.memoryState
    val connected = model.linkState == com.coucou.android.link.LinkState.CONNECTED
    val can = MemoryFlow.canSearch(connected, model.memoryOffered, query, state)
    fun search() { if (can) model.memorySearch(query) }

    LazyColumn(
        Modifier.fillMaxSize().padding(horizontal = Spacing.INSIDE.dp),
        contentPadding = PaddingValues(bottom = BarClearance), verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        item { ScreenTitle(stringResource(R.string.memory_title), onBack) }
        item {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(
                    query, { query = it.take(Protocol.MEMORY_QUERY_MAX) },
                    Modifier.fillMaxWidth(), singleLine = true,
                    placeholder = { Text(stringResource(R.string.memory_field_hint)) },
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), keyboardActions = KeyboardActions(onSearch = { search() }),
                )
                PillButton(
                    stringResource(if (state is MemoryState.Searching) R.string.memory_searching else R.string.memory_search), { search() },
                    Modifier.fillMaxWidth(), PillKind.PRIMARY, enabled = can,
                )
                // Said every time, in plain words, before and after any result.
                Text(stringResource(R.string.memory_privacy), style = TypeScale.SECONDARY.style(t.textDim.c()))
            }
        }
        when (state) {
            MemoryState.Idle -> item { Note(stringResource(if (connected) R.string.memory_empty else R.string.launch_not_connected)) }
            is MemoryState.Searching -> item { Note(stringResource(R.string.memory_searching)) }
            is MemoryState.Failed -> item {
                val text = when (state.problem) {
                    MemoryProblem.COMPUTER_ERROR -> stringResource(R.string.memory_error)
                    MemoryProblem.NO_ANSWER -> stringResource(R.string.memory_no_answer)
                    MemoryProblem.NOT_SENT -> stringResource(R.string.launch_not_connected)
                }
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(text, style = TypeScale.BODY.style(t.danger.c()))
                    state.detail?.let { Text(it, style = TypeScale.SECONDARY.style(t.textDim.c())) }
                }
            }
            is MemoryState.Results ->
                if (state.items.isEmpty()) item { Note(stringResource(R.string.memory_none)) }
                else items(state.items) { ResultCard(it) }
        }
    }
}

@Composable
private fun Note(text: String) {
    Text(text, Modifier.padding(vertical = 8.dp), style = TypeScale.BODY.style(tokens().textDim.c()))
}

/** One result: title, snippet, then where it comes from and when. TalkBack reads it as one sentence. */
@Composable
private fun ResultCard(item: MemoryItem) {
    val t = tokens()
    val spoken = MemoryFlow.spoken(item)
    Panel(Modifier.semantics(mergeDescendants = true) { contentDescription = spoken }) {
        Column(Modifier.fillMaxWidth().padding(Spacing.INSIDE.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (item.title.isNotEmpty()) Text(item.title, style = TypeScale.HEADLINE.style(t.text.c()), maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (item.snippet.isNotEmpty()) Text(item.snippet, style = TypeScale.BODY.style(t.text.c()), maxLines = 6, overflow = TextOverflow.Ellipsis)
            val meta = listOf(item.source, item.date).filter { it.isNotBlank() }.joinToString(" · ")
            if (meta.isNotEmpty()) Text(meta, style = TypeScale.LABEL.style(t.textDim.c()), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}
