export function modelName(model) {
  return model?.catalog?.name || model?.metadata?.name || model?.filename?.replace(/\.gguf$/i, "") || "Select model";
}

export function modelDetails(model) {
  const details = [model.size, model.metadata?.quantization];
  if (model.visionAvailable) details.push("Images");
  else if (model.catalog?.visionProjector) details.push("Projector missing");
  if (["verified", "detected"].includes(model.capabilities?.thinking)) details.push("Think");
  return details.filter(Boolean).join(" · ");
}

export function switchWarnings(model, { images, tokens, contextSize }) {
  const warnings = [];
  if (model.catalog?.status === "restricted") {
    warnings.push(model.catalog.description || "This model is restricted to testing.");
  }
  if (images && !model.visionAvailable) {
    warnings.push("This model can only read the text in this chat. Images will stay in the thread. Remove unsent images or choose an image-capable model before sending.");
  }
  const limit = Math.min(32768, contextSize || Infinity, model.metadata?.contextLength || Infinity);
  if (tokens && tokens + 256 >= limit) {
    warnings.push("This chat may exceed the available context. Your history will be kept, but you may need a larger context or a new chat.");
  }
  return warnings;
}

// Keep the displayed transcript intact when a text worker receives a vision chat.
export function historyForModel(messages, vision) {
  if (vision) return messages;
  return messages.map(message => Array.isArray(message.content) ? {
    ...message,
    content: message.content.map(item => item.type === "image_url" ? "[Image omitted]" : item.text).join("\n"),
  } : message);
}
