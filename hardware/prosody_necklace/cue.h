#pragma once
#include <stdint.h>

// Only fresh audio frames advance the persistence count. Silence and
// uncertainty cancel a pending cue but never bypass the minimum interval.
struct CueGate {
  bool enabled = false;
  bool outside = false;
  bool fired = false;
  uint8_t count = 0;
  uint32_t last = 0;
  uint32_t interval = 2000;

  bool update(bool valid, bool inRange, uint32_t now) {
    if (!enabled || !valid || inRange) {
      outside = false;
      count = 0;
      if (fired && now - last >= 30000) { interval = 2000; fired = false; }
      return false;
    }
    if (outside || ++count < 3) return false;
    outside = true;
    if (fired && now - last < interval) return false;
    if (fired) interval = interval >= 15000 ? 30000 : interval * 2;
    last = now;
    fired = true;
    return true;
  }
};

inline bool cueFresh(uint32_t now, uint32_t stamp) { return now - stamp < 500; }
inline bool cueDue(uint32_t now, uint32_t deadline) { return int32_t(now - deadline) >= 0; }
