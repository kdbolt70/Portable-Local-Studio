// Product UI flags. Local engines remain available to chat and the API.
export const features = Object.freeze({
  imageGeneration: false,
  standaloneTranscription: false,
  standaloneSpeech: false,
  chatDictation: true,
  homeRecents: false,
});

export function enabledScreen(id) {
  switch (id) {
    case "generator":
    case "image": return features.imageGeneration;
    case "speech": return features.standaloneTranscription;
    case "tts": return features.standaloneSpeech;
    default: return true;
  }
}
