// Speak only the same observations as the screen. Never include the
// prompt, recording name, a transcript or the speaker's goal.
export function buildPhraseSpeechSummary({ result, feedback } = {}) {
  if (!feedback) return '';
  const parts = [];
  if (result?.pitch) parts.push('Median pitch was ' + Math.round(result.pitch.medianHz) + ' hertz.');
  if (result?.resonance) parts.push('Estimated formant spacing was ' + Math.round(result.resonance.spacingHz) + ' hertz.');
  if (feedback.endingText && !feedback.takeaway.includes(feedback.endingText)) parts.push(feedback.endingText);
  parts.push(feedback.takeaway);
  return parts.join(' ');
}

export function localFeedbackVoice(synthesis) {
  try {
    const voices = synthesis?.getVoices?.() || [];
    return voices.find(v => v.localService === true && /^en(?:[-_]|$)/i.test(v.lang)) || null;
  } catch {
    return null;
  }
}
