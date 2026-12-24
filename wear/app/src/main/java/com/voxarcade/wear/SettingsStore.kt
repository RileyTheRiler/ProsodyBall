package com.voxarcade.wear

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.emptyPreferences
import androidx.datastore.preferences.core.floatPreferencesKey
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.map
import java.io.IOException

/** One process-wide Preferences DataStore, created via the standard top-level delegate. */
private val Context.necklaceDataStore: DataStore<Preferences> by preferencesDataStore(name = "vox_necklace")

/** The persisted necklace configuration (mode/intensity + the two metric bands: pitch in Hz
 *  and spectral brightness in %, the latter NOT the app's resonance metric). */
data class NecklaceSettings(
    val pitchAlerts: Boolean = false,
    val brightnessAlerts: Boolean = false,
    val mode: HapticMode = HapticMode.DISCREET,
    val intensity: Intensity = Intensity.GENTLE,
    val lowHz: Int = 130,
    val highHz: Int = 200,
    val brightLow: Int = 30,
    val brightHigh: Int = 70,
    val pitchDisplay: PitchDisplay = PitchDisplay.HZ,
    val brightnessDisplay: BrightnessDisplay = BrightnessDisplay.PERCENT,
    val brightnessMethod: BrightnessMethod = BrightnessMethod.LPC,
    // Calibrated ambient noise floor (RMS); 0 = uncalibrated, use built-in defaults.
    val noiseFloor: Float = 0f,
)

/**
 * Milestone 5 — settings persistence. Backs the necklace controls with Jetpack
 * DataStore so the user's mode, intensity, and pitch/brightness bands survive app
 * restarts instead of resetting every launch. Enums are stored by [Enum.name] so a
 * future reorder can't silently remap a saved value; unknown/missing keys fall back
 * to the [NecklaceSettings] defaults.
 */
class SettingsStore(private val context: Context) {

    private object Keys {
        val PITCH_ALERTS = booleanPreferencesKey("pitch_alerts")
        val BRIGHTNESS_ALERTS = booleanPreferencesKey("brightness_alerts")
        val MODE = stringPreferencesKey("mode")
        val INTENSITY = stringPreferencesKey("intensity")
        val LOW_HZ = intPreferencesKey("low_hz")
        val HIGH_HZ = intPreferencesKey("high_hz")
        // The four `res_*` storage keys keep their original names on purpose. The Kotlin
        // names moved to `bright*` because the value was never resonance; the persisted keys
        // are a storage contract, and renaming them would silently reset every existing
        // user's band, display mode and method on upgrade. Truth-in-labelling costs no
        // migration.
        val RES_LOW = intPreferencesKey("res_low")
        val RES_HIGH = intPreferencesKey("res_high")
        val PITCH_DISPLAY = stringPreferencesKey("pitch_display")
        val RES_DISPLAY = stringPreferencesKey("res_display")
        val RES_METHOD = stringPreferencesKey("res_method")
        val NOISE_FLOOR = floatPreferencesKey("noise_floor")
    }

    // Single source of truth for defaults, referenced below so the fallbacks can't
    // drift from the NecklaceSettings declaration.
    private val defaults = NecklaceSettings()

    // .catch keeps a transient DataStore read failure (IOException) from tearing down
    // the flow — and the UI collecting it — by falling back to empty (= all defaults).
    val flow: Flow<NecklaceSettings> = context.necklaceDataStore.data
        .catch { e -> if (e is IOException) emit(emptyPreferences()) else throw e }
        .map { p ->
            val low = (p[Keys.LOW_HZ] ?: defaults.lowHz)
                .coerceIn(PitchDetector.MIN_HZ.toInt(), PitchDetector.MAX_HZ.toInt() - 10)
            val dark = (p[Keys.RES_LOW] ?: defaults.brightLow).coerceIn(0, 95)
            NecklaceSettings(
                pitchAlerts = p[Keys.PITCH_ALERTS] ?: defaults.pitchAlerts,
                brightnessAlerts = p[Keys.BRIGHTNESS_ALERTS] ?: defaults.brightnessAlerts,
                mode = p[Keys.MODE]?.let { runCatching { HapticMode.valueOf(it) }.getOrNull() }
                    ?: defaults.mode,
                intensity = p[Keys.INTENSITY]?.let { runCatching { Intensity.valueOf(it) }.getOrNull() }
                    ?: defaults.intensity,
                lowHz = low,
                highHz = (p[Keys.HIGH_HZ] ?: defaults.highHz).coerceIn(low + 10, PitchDetector.MAX_HZ.toInt()),
                brightLow = dark,
                brightHigh = (p[Keys.RES_HIGH] ?: defaults.brightHigh).coerceIn(dark + 5, 100),
                pitchDisplay = p[Keys.PITCH_DISPLAY]?.let { runCatching { PitchDisplay.valueOf(it) }.getOrNull() }
                    ?: defaults.pitchDisplay,
                brightnessDisplay = p[Keys.RES_DISPLAY]?.let { runCatching { BrightnessDisplay.valueOf(it) }.getOrNull() }
                    ?: defaults.brightnessDisplay,
                brightnessMethod = p[Keys.RES_METHOD]?.let { runCatching { BrightnessMethod.valueOf(it) }.getOrNull() }
                    ?: defaults.brightnessMethod,
                noiseFloor = p[Keys.NOISE_FLOOR]?.takeIf { it in 0f..0.2f } ?: defaults.noiseFloor,
            )
        }

    suspend fun setPitchAlerts(v: Boolean) = context.necklaceDataStore.edit { it[Keys.PITCH_ALERTS] = v }
    suspend fun setBrightnessAlerts(v: Boolean) = context.necklaceDataStore.edit { it[Keys.BRIGHTNESS_ALERTS] = v }
    suspend fun setMode(v: HapticMode) = context.necklaceDataStore.edit { it[Keys.MODE] = v.name }
    suspend fun setIntensity(v: Intensity) = context.necklaceDataStore.edit { it[Keys.INTENSITY] = v.name }
    suspend fun setLowHz(v: Int) = context.necklaceDataStore.edit { it[Keys.LOW_HZ] = v }
    suspend fun setHighHz(v: Int) = context.necklaceDataStore.edit { it[Keys.HIGH_HZ] = v }
    suspend fun setBrightLow(v: Int) = context.necklaceDataStore.edit { it[Keys.RES_LOW] = v }
    suspend fun setBrightHigh(v: Int) = context.necklaceDataStore.edit { it[Keys.RES_HIGH] = v }
    suspend fun setBrightBand(low: Int, high: Int) = context.necklaceDataStore.edit {
        it[Keys.RES_LOW] = low
        it[Keys.RES_HIGH] = high
    }
    suspend fun setPitchDisplay(v: PitchDisplay) = context.necklaceDataStore.edit { it[Keys.PITCH_DISPLAY] = v.name }
    suspend fun setBrightnessDisplay(v: BrightnessDisplay) = context.necklaceDataStore.edit { it[Keys.RES_DISPLAY] = v.name }
    suspend fun setBrightnessMethod(v: BrightnessMethod) = context.necklaceDataStore.edit { it[Keys.RES_METHOD] = v.name }
    suspend fun setNoiseFloor(v: Float) = context.necklaceDataStore.edit { it[Keys.NOISE_FLOOR] = v }
}
