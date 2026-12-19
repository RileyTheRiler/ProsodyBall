// A browser can expose both methods even when the peripheral supports only one.
export function writeCharacteristic(ch, data, acknowledge = false) {
  const p = ch.properties;
  const fast = ch.writeValueWithoutResponse && (!p || p.writeWithoutResponse);
  const reliable = ch.writeValueWithResponse && (!p || p.write);
  if (reliable && (acknowledge || !fast)) return ch.writeValueWithResponse(data);
  if (fast) return ch.writeValueWithoutResponse(data);
  if (ch.writeValue && (!p || p.write || p.writeWithoutResponse)) return ch.writeValue(data);
  throw new Error('This Bluetooth characteristic does not support writing.');
}
