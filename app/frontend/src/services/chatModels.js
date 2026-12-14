export function modelName(model) {
  return model?.catalog?.name || model?.packageName || model?.metadata?.name || model?.filename?.replace(/\.gguf$/i, "") || "Select model";
}

export function modelBadges(model) {
  const badges = [];
  if (model.visionAvailable) badges.push("Images");
  else if (model.catalog?.visionProjector) badges.push("Projector missing");
  if (["verified", "detected"].includes(model.capabilities?.thinking)) badges.push("Think");
  if (model.capabilities?.toolCalling === "verified") badges.push("Tools");
  if (model.catalog?.category === "coding") badges.push("Coding");
  return badges;
}

export function modelDetails(model) {
  return [model.size, model.metadata?.quantization, ...modelBadges(model)].filter(Boolean).join(" \u00b7 ");
}

export function publisher(model) {
  return model.catalog?.publisher || model.metadata?.publisher;
}

export function inventoryGroups(models, search) {
  const query = search.trim().toLowerCase();
  const included = [], extra = [];
  for (const model of models) {
    if (model.isProjector) continue;
    const fields = [modelName(model), publisher(model), model.filename, model.catalog?.description,
      model.catalog?.status, model.metadata?.quantization, ...modelBadges(model)];
    if (query && !fields.some(field => String(field || "").toLowerCase().includes(query))) continue;
    (model.packaged || model.catalog?.included === true ? included : extra).push(model);
  }
  return [{ label: "Included with Pepper", items: included }, { label: "My additional models", items: extra }];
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

// Only explicit choices from chat and Models can change the portable preference.
// A settings reload or an internal benchmark can start a worker independently.
export async function loadSelection(start, filename, options, confirm, cancelled = () => false) {
  const request = { ...options, rememberSelection: true };
  try {
    return await start(filename, request);
  } catch (error) {
    if (cancelled()) return null;
    if (error.code !== "CPU_RETRY_AVAILABLE") throw error;
    const retry = await confirm({
      title: "Try loading on CPU?",
      message: error.message + "\n\nRetry with a 2,048-token context and no GPU offload. You can also cancel and choose another model.",
      confirmLabel: "Retry on CPU",
      cancelLabel: "Cancel",
    });
    if (!retry || cancelled()) return null;
    return start(filename, { ...request, cpuRetry: true });
  }
}
