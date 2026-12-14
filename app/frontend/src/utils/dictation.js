export function chooseSpeechModel(models) {
  const installed = models.filter(m => m.installed && !m.missing && m.sizeBytes > 0);
  return installed.find(m => m.id === "base.en") || installed.find(m => m.recommended) || installed[0];
}

export function appendDictation(draft, text) {
  return draft + (draft && !/\s$/.test(draft) ? " " : "") + text.trim().replace(/\s+/g, " ");
}

// The recorder produces 16 kHz mono PCM16 with a 44-byte WAV header.
// Skip very short or silent input before Whisper can invent a transcript.
export async function hasSound(blob) {
  const samples = new Int16Array(await blob.slice(44).arrayBuffer());
  if (samples.length < 4800) return false;
  let audible = 0;
  for (const sample of samples) {
    if (Math.abs(sample) > 80 && ++audible >= 160) return true;
  }
  return false;
}
