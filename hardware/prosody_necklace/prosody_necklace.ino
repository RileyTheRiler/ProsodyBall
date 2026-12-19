// Vox Ball necklace. Haptics require a BLE command after each boot.
// Limits persist in NVS. Only a sustained excursion on fresh samples may buzz.
#include "config.h"
#include <driver/i2s.h>
#include <Preferences.h>
#include <BLEDevice.h>
#include <BLEUtils.h>
#include <BLEServer.h>
#include <BLE2902.h>
#include <Adafruit_NeoPixel.h>
#include "dsp.h"
#include "cue.h"
#include <atomic>

// --- cross-core handoff ---
static QueueHandle_t gResultQueue;      // length 1, overwritten with the latest frame
static VoxDsp        gDsp;              // owned by the audio task (core 0)
static std::atomic<bool> gRecalRequest(false);

static Adafruit_NeoPixel statusLed(1, STATUS_LED_PIN, NEO_GRB + NEO_KHZ800);

static inline float clampf(float v, float lo, float hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

// ====================================================================
// Persisted settings (NVS) — trimmed version of the T-Watch's Settings struct,
// with no display-related fields.
// ====================================================================
enum HapticSrc { HSRC_PITCH = 0, HSRC_RESONANCE, HSRC_WEIGHT, HSRC_COUNT };

struct NecklaceSettings {
  uint8_t lowerPct = 0;
  uint8_t  hapticSrc    = HSRC_PITCH;  // which metric drives the buzz trigger
  uint8_t  hapticThr    = 50;          // % cap, used by RESONANCE/WEIGHT modes
  uint16_t targetLoHz   = 145;         // pitch-mode target band (matches the T-Watch default)
  uint16_t targetHiHz   = 175;
};
static NecklaceSettings gCfg;
static QueueHandle_t pendingSettings;
static CueGate cues;
struct Measurement { VoxResult result; uint32_t at; };
static Preferences      gPrefs;

// Clamp every persisted field to its valid range — NVS can return stale/corrupt
// values (e.g. after a firmware change).
static void sanitizeSettings() {
  if (gCfg.hapticSrc >= HSRC_COUNT) gCfg.hapticSrc = HSRC_PITCH;
  if (gCfg.hapticThr > 100) gCfg.hapticThr = 50;
  if (gCfg.lowerPct > gCfg.hapticThr) gCfg.lowerPct = 0;
  const uint16_t minHz = (uint16_t)VOX_PITCH_MIN_HZ, maxHz = (uint16_t)VOX_PITCH_MAX_HZ;
  if (gCfg.targetLoHz < minHz || gCfg.targetLoHz > maxHz - 10) gCfg.targetLoHz = 145;
  if (gCfg.targetHiHz < minHz + 10 || gCfg.targetHiHz > maxHz) gCfg.targetHiHz = 175;
  if (gCfg.targetHiHz < gCfg.targetLoHz + 10) gCfg.targetHiHz = gCfg.targetLoHz + 10;
}

static void loadSettings() {
  gPrefs.begin("necklace", true);
  gCfg.hapticSrc    = gPrefs.getUChar("hsrc", gCfg.hapticSrc);
  gCfg.lowerPct = gPrefs.getUChar("lower", 0);
  gCfg.hapticThr    = gPrefs.getUChar("hthr", gCfg.hapticThr);
  gCfg.targetLoHz   = gPrefs.getUShort("tlo", gCfg.targetLoHz);
  gCfg.targetHiHz   = gPrefs.getUShort("thi", gCfg.targetHiHz);
  gPrefs.end();
  sanitizeSettings();
}
static void saveSettings() {
  gPrefs.begin("necklace", false);
  gPrefs.putUChar("hsrc", gCfg.hapticSrc);
  gPrefs.putUChar("lower", gCfg.lowerPct);
  gPrefs.putUChar("hthr", gCfg.hapticThr);
  gPrefs.putUShort("tlo", gCfg.targetLoHz);
  gPrefs.putUShort("thi", gCfg.targetHiHz);
  gPrefs.end();
}

// ====================================================================
// Audio capture + DSP — runs on core 0 (identical shape to twatch_voxball's audioTask)
// ====================================================================
static bool initMic() {
  i2s_config_t i2s_config = {
    .mode = (i2s_mode_t)(I2S_MODE_MASTER | I2S_MODE_RX | I2S_MODE_PDM),
    .sample_rate = VOX_SAMPLE_RATE,
    .bits_per_sample = I2S_BITS_PER_SAMPLE_16BIT,
    .channel_format = I2S_CHANNEL_FMT_RIGHT_LEFT,
    .communication_format = (i2s_comm_format_t)(I2S_COMM_FORMAT_I2S | I2S_COMM_FORMAT_I2S_MSB),
    .intr_alloc_flags = ESP_INTR_FLAG_LEVEL1,
    .dma_buf_count = 4,
    .dma_buf_len = 256,
  };
  i2s_pin_config_t pin_cfg;
  pin_cfg.bck_io_num   = I2S_PIN_NO_CHANGE;
  pin_cfg.ws_io_num    = MIC_CLOCK_PIN;
  pin_cfg.data_out_num = I2S_PIN_NO_CHANGE;
  pin_cfg.data_in_num  = MIC_DATA_PIN;

  if (i2s_driver_install(MIC_PORT, &i2s_config, 0, NULL) != ESP_OK) return false;
  if (i2s_set_pin(MIC_PORT, &pin_cfg) != ESP_OK) return false;
  if (i2s_set_clk(MIC_PORT, VOX_SAMPLE_RATE, I2S_BITS_PER_SAMPLE_16BIT, I2S_CHANNEL_MONO) != ESP_OK)
    return false;
  return true;
}

static void audioTask(void *) {
  static int16_t raw[VOX_FRAME_SAMPLES];
  static float   frame[VOX_FRAME_SAMPLES];
  const float dt = (float)VOX_FRAME_SAMPLES / (float)VOX_SAMPLE_RATE; // ~64 ms

  for (;;) {
    if (gRecalRequest.exchange(false)) gDsp.recalibrate();

    size_t bytesRead = 0;
    esp_err_t err = i2s_read(MIC_PORT, (char *)raw, sizeof(raw), &bytesRead, portMAX_DELAY);
    if (err != ESP_OK || bytesRead != sizeof(raw)) {  // keep the fixed DSP frame contract
      vTaskDelay(pdMS_TO_TICKS(1));
      continue;
    }
    for (int i = 0; i < VOX_FRAME_SAMPLES; i++) frame[i] = raw[i] / 32768.0f; // int16 -> [-1,1)

    VoxResult res = gDsp.process(frame, VOX_FRAME_SAMPLES, dt);
    Measurement measurement{res, millis()};
    xQueueOverwrite(gResultQueue, &measurement);  // keep only the freshest frame
  }
}

// ====================================================================
// The cue gate decides when a valid excursion may trigger the motor.
// ====================================================================
static bool isInRange(const VoxResult &res) {
  if (!res.voiced) return true; // don't judge silence — only while actually speaking
  float thr = gCfg.hapticThr / 100.0f;
  switch (gCfg.hapticSrc) {
    case HSRC_RESONANCE: return res.resonance >= gCfg.lowerPct / 100.0f && res.resonance <= thr;
    case HSRC_WEIGHT:    return res.weight <= thr;
    default:             return res.pitchHz >= gCfg.targetLoHz && res.pitchHz <= gCfg.targetHiHz; // HSRC_PITCH
  }
}

// 0..1 reading of whichever metric is currently selected — used for the
// status notification's live readout.
static float metricValue01(const VoxResult &res) {
  switch (gCfg.hapticSrc) {
    case HSRC_RESONANCE: return res.resonance;
    case HSRC_WEIGHT:    return res.weight;
    default:             return res.pitchPos; // HSRC_PITCH
  }
}

// ====================================================================
// Vibration motor — non-blocking one-shot (no delay(), so it never stalls
// the audio/BLE work happening in the same loop()).
// ====================================================================
static bool motorRunning = false;
static uint32_t gMotorOffAtMs = 0;

static void buzzMotor(uint32_t nowMs, uint16_t ms = 60) {
  digitalWrite(MOTOR_GATE_PIN, HIGH);
  motorRunning = true;
  gMotorOffAtMs = nowMs + ms;
}
static void serviceMotor(uint32_t nowMs) {
  if (motorRunning && cueDue(nowMs, gMotorOffAtMs)) {
    motorRunning = false;
    digitalWrite(MOTOR_GATE_PIN, LOW);
    gMotorOffAtMs = 0;
  }
}

// ====================================================================
// BLE GATT server — peripheral role (the necklace IS the device the phone
// connects to), unlike the T-Watch's BLE *client* mode that drives the orb.
// ====================================================================
#define NECKLACE_SERVICE_UUID     "5b1e0010-8a0e-4f1b-9c5a-2f3d4e5a6b7c"
#define NECKLACE_CALIB_CHAR_UUID  "5b1e0011-8a0e-4f1b-9c5a-2f3d4e5a6b7c"
#define NECKLACE_STATUS_CHAR_UUID "5b1e0012-8a0e-4f1b-9c5a-2f3d4e5a6b7c"

static BLEServer *gBleServer = nullptr;
static BLECharacteristic *gStatusChar = nullptr;
static volatile bool gBleConnected = false;

class NecklaceServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer *) override { gBleConnected = true; }
  void onDisconnect(BLEServer *) override {
    gBleConnected = false;
    BLEDevice::startAdvertising(); // resume advertising so the phone can reconnect
  }
};

// Six-byte legacy command, optionally followed by a lower resonance
// bound in percent. Only the main loop updates gCfg or writes NVS.
class CalibCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic *ch) override {
    auto v = ch->getValue();
    if (!pendingSettings || (v.length() != 6 && v.length() != 7)) return;
    NecklaceSettings next;
    next.hapticSrc = uint8_t(v[0]);
    next.hapticThr = uint8_t(v[1]);
    next.targetLoHz = uint8_t(v[2]) | (uint16_t(uint8_t(v[3])) << 8);
    next.targetHiHz = uint8_t(v[4]) | (uint16_t(uint8_t(v[5])) << 8);
    if (v.length() == 7) next.lowerPct = uint8_t(v[6]);
    if (next.hapticSrc > HSRC_RESONANCE || next.hapticThr > 100 || next.lowerPct > next.hapticThr) return;
    if (next.hapticSrc == HSRC_PITCH && (next.targetLoHz < VOX_PITCH_MIN_HZ ||
        next.targetHiHz > VOX_PITCH_MAX_HZ || next.targetHiHz < next.targetLoHz + 10)) return;
    xQueueOverwrite(pendingSettings, &next);
  }
};

static void initBle() {
  pendingSettings = xQueueCreate(1, sizeof(NecklaceSettings));
  BLEDevice::init("Pendant");
  gBleServer = BLEDevice::createServer();
  gBleServer->setCallbacks(new NecklaceServerCallbacks());

  BLEService *svc = gBleServer->createService(NECKLACE_SERVICE_UUID);

  BLECharacteristic *calibChar = svc->createCharacteristic(
      NECKLACE_CALIB_CHAR_UUID, BLECharacteristic::PROPERTY_WRITE | BLECharacteristic::PROPERTY_WRITE_NR);
  calibChar->setCallbacks(new CalibCallbacks());

  gStatusChar = svc->createCharacteristic(
      NECKLACE_STATUS_CHAR_UUID, BLECharacteristic::PROPERTY_NOTIFY);
  gStatusChar->addDescriptor(new BLE2902());

  svc->start();
  gBleServer->getAdvertising()->addServiceUUID(NECKLACE_SERVICE_UUID);
  gBleServer->getAdvertising()->start();
  Serial.println("BLE active. Broadcasting as: 'ProsodyBall-Necklace'");
}

// Status packet, 8 bytes: [flags, onTargetPct, voicedSeconds LE u16,
// currentMetricVal, batteryPct, reserved, reserved]. Throttled to ~1 Hz by the caller.
static void sendStatusNotify(const VoxResult &latest, bool micOk, uint16_t voicedSeconds,
                              uint8_t onTargetPct) {
  if (!gBleConnected || !gStatusChar) return;
  uint8_t flags = 0;
  if (micOk) flags |= 0x01;
  if (gDsp.calibrating()) flags |= 0x02;
  flags |= 0x04; // sessionActive — always true while the firmware is running
  uint8_t metricVal = (uint8_t)(clampf(metricValue01(latest), 0.0f, 1.0f) * 100.0f + 0.5f);
  uint8_t pkt[8] = {
    flags,
    onTargetPct,
    (uint8_t)(voicedSeconds & 0xff), (uint8_t)((voicedSeconds >> 8) & 0xff),
    metricVal,
    0xFF, // batteryPct — not available on this board revision (see README)
    0, 0, // reserved
  };
  gStatusChar->setValue(pkt, 8);
  gStatusChar->notify();
}

// ====================================================================
void setup() {
  Serial.begin(115200);
  loadSettings();

  pinMode(MOTOR_GATE_PIN, OUTPUT);
  digitalWrite(MOTOR_GATE_PIN, LOW);

  statusLed.begin();
  statusLed.setBrightness(60);
  statusLed.setPixelColor(0, statusLed.Color(0, 150, 150)); // boot teal — mirrors the
  statusLed.show();                                          // orb/watch self-test
  delay(800);

  bool micOk = initMic();
  gResultQueue = xQueueCreate(1, sizeof(Measurement));
  BaseType_t audioOk = (micOk && gResultQueue)
      ? xTaskCreatePinnedToCore(audioTask, "audio", 8192, NULL, 2, NULL, 0) // core 0
      : pdFAIL;

  initBle();

  if (!micOk || !gResultQueue || audioOk != pdPASS) {
    statusLed.setPixelColor(0, statusLed.Color(150, 0, 0)); // red: startup failed
    statusLed.show();
    Serial.println("Startup failed (mic or audio task).");
    for (;;) delay(1000);
  }

  statusLed.setPixelColor(0, statusLed.Color(20, 20, 20)); // dim white: idle/running
  statusLed.show();
  Serial.println("ProsodyBall Necklace ready.");
}

void loop() {
  static VoxResult latest = {};
  static uint32_t lastMs = 0, lastStatusMs = 0;
  static float voicedTime = 0.0f, inTargetTime = 0.0f;
  static uint32_t ledFlashUntilMs = 0;

  if (pendingSettings && xQueueReceive(pendingSettings, &gCfg, 0) == pdTRUE) {
    sanitizeSettings();
    saveSettings();
    cues.enabled = true;
    cues.update(false, true, millis());
    gRecalRequest = true;
    latest = {};
    voicedTime = inTargetTime = 0;
  }
  static uint32_t lastDsp = 0;
  static bool haveAudio = false;
  Measurement got;
  bool fresh = gResultQueue && xQueueReceive(gResultQueue, &got, 0) == pdTRUE;
  if (fresh) { latest = got.result; lastDsp = got.at; haveAudio = true; }
  uint32_t now = millis();
  if (!haveAudio || !cueFresh(now, lastDsp)) {
    latest = {};
    haveAudio = false;
    cues.update(false, true, now);
  }
  float dt = lastMs ? (now - lastMs) / 1000.0f : 0.064f;
  lastMs = now;

  bool inRange = isInRange(latest);
  const bool valid = latest.voiced && latest.confidence >= 0.65f &&
      (gCfg.hapticSrc == HSRC_PITCH || (latest.f3 > 0 && latest.formantConf >= 0.4f));
  if (valid) { voicedTime += dt; if (inRange) inTargetTime += dt; }

  if (fresh && cues.update(valid, inRange, now)) {
    buzzMotor(now);
    statusLed.setPixelColor(0, statusLed.Color(150, 40, 0)); // amber flash: "you're outside your range"
    statusLed.show();
    ledFlashUntilMs = now + 150;
  }
  if (ledFlashUntilMs && cueDue(now, ledFlashUntilMs)) {
    statusLed.setPixelColor(0, gBleConnected ? statusLed.Color(0, 0, 90) : statusLed.Color(20, 20, 20));
    statusLed.show();
    ledFlashUntilMs = 0;
  }
  serviceMotor(now);

  if (now - lastStatusMs >= 1000) {
    lastStatusMs = now;
    uint8_t pct = voicedTime > 1.0f ? (uint8_t)(100.0f * inTargetTime / voicedTime + 0.5f) : 0;
    uint16_t vSec = (uint16_t)fminf(voicedTime, 65535.0f);
    sendStatusNotify(latest, haveAudio, vSec, pct);
  }

  delay(16);
}
