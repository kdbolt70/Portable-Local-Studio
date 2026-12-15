// Read only GGUF v2/v3 metadata. Tokenizer arrays can precede the chat template
// by many megabytes. Skip values in bounded windows, never materialize the vocabulary.
const fs = require("node:fs");
const crypto = require("node:crypto");

const widths = [1, 1, 2, 2, 4, 4, 4, 1, 0, 0, 8, 8, 8];
const quantizations = {
  0: "F32", 1: "F16", 2: "Q4_0", 3: "Q4_1", 7: "Q8_0", 8: "Q5_0", 9: "Q5_1",
  10: "Q2_K", 11: "Q3_K_S", 12: "Q3_K_M", 13: "Q3_K_L", 14: "Q4_K_S",
  15: "Q4_K_M", 16: "Q5_K_S", 17: "Q5_K_M", 18: "Q6_K", 32: "BF16", 38: "MXFP4",
};
function parse(fd) {
  const limit = Math.min(fs.fstatSync(fd).size, 128 * 1024 * 1024);
  const window = Buffer.allocUnsafe(256 * 1024);
  let pos = 0, start = -1, end = 0;
  function advance(n) {
    if (!Number.isSafeInteger(n) || n < 0 || n > limit - pos) throw Error("Invalid or oversized GGUF metadata");
    pos += n;
    return pos - n;
  }
  function take(n) {
    const at = advance(n);
    if (n > window.length) {
      const buf = Buffer.allocUnsafe(n);
      if (fs.readSync(fd, buf, 0, n, at) !== n) throw Error("Short GGUF read");
      return buf;
    }
    if (pos > end || at < start) {
      start = at;
      end = at + fs.readSync(fd, window, 0, Math.min(window.length, limit - at), at);
      if (pos > end) throw Error("Short GGUF read");
    }
    return window.subarray(at - start, pos - start);
  }
  const u32 = () => take(4).readUInt32LE();
  const u64 = () => Number(take(8).readBigUInt64LE());
  function string(max) {
    const n = u64();
    if (n > max) throw Error("Excessive GGUF string");
    return take(n).toString("utf8");
  }
  if (take(4).toString() !== "GGUF" || ![2, 3].includes(u32())) throw Error("Unsupported GGUF header");
  const tensors = u64();
  const count = u64();
  if (count > 65536) throw Error("Excessive GGUF keys");
  const fields = Object.create(null);
  for (let i = 0; i < count; i++) {
    const key = string(1024);
    const type = u32();
    if (type === 9) {
      const item = u32(), length = u64();
      if (item === 8) {
        if (length > 2000000) throw Error("Excessive GGUF array");
        for (let j = 0; j < length; j++) advance(u64());
      } else {
        if (!widths[item]) throw Error("Unsupported GGUF array");
        advance(widths[item] * length);
      }
    } else if (type === 8) {
      if (key === "tokenizer.chat_template") fields[key] = string(1024 * 1024);
      else if (/^general\.(architecture|name|basename|size_label|type|organization|finetune|base_model\.0\.name)$|^tokenizer\.ggml\.(model|pre)$|^clip\.vision\.projector_type$/.test(key)) fields[key] = string(4096);
      else advance(u64());
    } else {
      if (!widths[type]) throw Error("Unsupported GGUF type");
      const bytes = take(widths[type]);
      if ([0, 2, 4, 7, 10].includes(type)) fields[key] = type === 10 ? Number(bytes.readBigUInt64LE()) : bytes.readUIntLE(0, bytes.length);
    }
  }
  const architecture = fields["general.architecture"];
  if (typeof architecture !== "string" || !architecture) throw Error("Missing GGUF architecture");
  const template = typeof fields["tokenizer.chat_template"] === "string" ? fields["tokenizer.chat_template"] : "";
  const fileType = fields["general.file_type"];
  const isProjector = architecture === "clip" || architecture === "mmproj" || fields["general.type"] === "mmproj";
  return {
    architecture, tensors, isProjector, name: fields["general.name"], family: fields["general.basename"],
    baseModel: fields["general.base_model.0.name"], publisher: fields["general.organization"],
    sizeLabel: fields["general.size_label"], parameters: fields["general.parameter_count"],
    contextLength: fields[architecture + ".context_length"], fileType, quantization: quantizations[fileType],
    blockCount: fields[architecture + ".block_count"],
    tokenizer: fields["tokenizer.ggml.model"], preTokenizer: fields["tokenizer.ggml.pre"],
    projectorType: fields["clip.vision.projector_type"], visionEncoder: !!fields["clip.has_vision_encoder"],
    templateHash: template ? crypto.createHash("sha256").update(template).digest("hex") : null,
    capabilities: {
      chat: template ? "detected" : "unknown",
      thinking: /{[%{][^{}]*\benable_thinking\b/.test(template) ? "detected" : "unknown",
      toolCalling: /\btools\b/.test(template) && /tool_call|tool_response|tool_use/.test(template) ? "detected" : "unknown",
      vision: /image_token|<\|image|['"]image['"]/.test(template) ? "detected" : "unknown",
    },
  };
}

const cache = new Map();
function readGguf(file) {
  const stat = fs.statSync(file);
  const key = [stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino].join(":");
  const previous = cache.get(file);
  if (previous?.key === key) return previous.value;
  const fd = fs.openSync(file, "r");
  try {
    const value = parse(fd);
    if (cache.size >= 256) cache.clear();
    cache.set(file, { key, value });
    return value;
  } finally {
    fs.closeSync(fd);
  }
}
module.exports = { readGguf };
