package com.coucou.android.mochi.outfit

import com.coucou.android.mochi.BotState

/**
 * Port of `windows/src/mochi/skin-outfits.ts`:
 * unified dispatch across built-in [Outfit]s and JSON [Skins].
 */
object SkinOutfits {
    private val STATE_KEEPS = setOf(BotState.ERROR, BotState.RATELIMIT, BotState.APPROVAL)

    fun lookRange(selection: String): Double =
        Skins.skinFor(selection)?.lookRange ?: 1.0

    fun stateTintScale(state: BotState, selection: String): Double =
        if (Skins.skinBody(selection) != null && state !in STATE_KEEPS) 0.3 else 1.0

    fun bodyColors(selection: String): Pair<String, String>? = when {
        selection == Outfit.PUMPKIN.id -> PUMPKIN_BODY
        else -> Skins.skinBody(selection)
    }

    fun glowColor(selection: String): String? =
        Skins.skinFor(selection)?.glow

    fun drawOutfitBehind(ctx: Ctx2D, selection: String, h: Head, st: OutfitState) {
        val skin = Skins.skinFor(selection)
        if (skin != null) {
            Skins.drawSkin(ctx, skin, h, Skins.SkinState(st.presence, st.morph), Skins.SkinLayer.BEHIND)
        } else {
            val builtIn = Outfit.entries.firstOrNull { it.id == selection } ?: Outfit.NONE
            com.coucou.android.mochi.outfit.drawOutfitBehind(ctx, builtIn, h, st)
        }
    }

    fun drawOutfitBody(ctx: Ctx2D, selection: String, h: Head, st: OutfitState) {
        val skin = Skins.skinFor(selection)
        if (skin != null) {
            Skins.drawSkin(ctx, skin, h, Skins.SkinState(st.presence, st.morph), Skins.SkinLayer.BODY)
        }
    }

    fun drawOutfitFront(ctx: Ctx2D, selection: String, h: Head, st: OutfitState) {
        val skin = Skins.skinFor(selection)
        if (skin != null) {
            Skins.drawSkin(ctx, skin, h, Skins.SkinState(st.presence, st.morph), Skins.SkinLayer.FRONT)
        } else {
            val builtIn = Outfit.entries.firstOrNull { it.id == selection } ?: Outfit.NONE
            com.coucou.android.mochi.outfit.drawOutfitFront(ctx, builtIn, h, st)
        }
    }
}
