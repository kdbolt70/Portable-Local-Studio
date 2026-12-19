import Reader from "./Reader";
import { selectPages } from "../services/readerChat";
import EvidenceStatus from "./EvidenceStatus";
import Launcher from "./Launcher";
import { brand } from "../branding";
import { features } from "../features";
import ChatDictation from "./ChatDictation";
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Library, LoaderCircle, Trash2, Square, X, ChevronDown, Globe2, Plus, PenLine, Lightbulb, Zap, FileText, ArrowUp, Brain, Mic, AudioLines, Image as ImageIcon, PanelLeft } from "lucide-react";
import {
  getBackendStatus,
  stopServer,
  getDownloadProgress,
  getLlmStatus,
  getModelFit, loadingPreferences, verifyModel,
  getTextInventory,
  streamChatWithLlm,
  startLlm,
  stopLlm,
} from "../services/api";
import katex from "katex";
import { useModelAdvice } from "./ModelAdvice";
import { startPreferred, checkedOptions, draftAdjustment, fitAdvisory } from "../services/modelAdvice";
import ChatModelPicker from "./ChatModelPicker";
import { modelName, historyForModel, switchWarnings, loadSelection } from "../services/chatModels";
import LibraryPicker from "./LibraryPicker";
import LibraryStatus from "./LibraryStatus";
import { referenceDate, referenceLabel } from "../services/library";
import { answerSource, expandCitations, retryQuestion } from "../services/answerSource";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import "katex/dist/katex.min.css";

// Splits model reasoning from the answer. Reasoning is always extracted (and shown collapsed
// when Deep Think is off), because some models think even when it was not requested.
const processMessageContent = (rawText, apiReasoning = "") => {
  if (typeof rawText !== "string") {
    return { content: rawText, reasoning: apiReasoning || "" };
  }
  if (apiReasoning) {
    return { content: rawText.replace(/<\/?think>/g, "").trim(), reasoning: String(apiReasoning).trim() };
  }

  const cleanReasoningControlTags = (value) => String(value || "")
    .replace(/<\|channel\|>thought/g, "")
    .replace(/<\|channel\|>model/g, "")
    .replace(/<\|turn\|>model/g, "")
    .replace(/<\|im_start\|>model/g, "")
    .replace(/<\|think\|>|<\|thought\|>|<think>|<thinking>|<thought>/g, "")
    .replace(/<\|\/think\|>|<\|\/thought\|>|<\/think>|<\/thinking>|<\/thought>/g, "")
    .trim();

  const startTags = ["<|channel|>thought", "<|think|>", "<|thought|>", "<think>", "<thinking>", "<thought>"];
  const endTags = ["<|channel|>model", "<|turn>model", "<|im_start|>model", "</think>", "</thinking>", "</thought>", "<|/think|>", "<|/thought|>"];

  let startIdx = -1;
  let matchedStartTag = "";

  for (const tag of startTags) {
    const idx = rawText.indexOf(tag);
    if (idx !== -1 && (startIdx === -1 || idx < startIdx)) {
      startIdx = idx;
      matchedStartTag = tag;
    }
  }

  if (startIdx === -1) {
    return { content: cleanReasoningControlTags(rawText), reasoning: "" };
  }

  let endIdx = -1;
  for (const tag of endTags) {
    const idx = rawText.indexOf(tag, startIdx + matchedStartTag.length);
    if (idx !== -1 && (endIdx === -1 || idx < endIdx)) {
      endIdx = idx;
    }
  }

  if (endIdx === -1) {
    const rawReasoning = rawText.substring(startIdx + matchedStartTag.length);
    return { content: "", reasoning: cleanReasoningControlTags(rawReasoning) };
  }

  const rawReasoning = rawText.substring(startIdx + matchedStartTag.length, endIdx);
  const rawContent = rawText.substring(endIdx);

  return {
    content: cleanReasoningControlTags(rawContent),
    reasoning: cleanReasoningControlTags(rawReasoning)
  };
};

function ChatThinkingSection({ reasoning, timeElapsed, isComplete }) {
  const [isExpanded, setIsExpanded] = useState(true);

  const formattedTime = timeElapsed > 0 
    ? ` (${timeElapsed.toFixed(timeElapsed < 10 ? 1 : 0)}s)`
    : "";

  return (
    <div className="chat-thinking-container">
      <button
        onClick={() => setIsExpanded(!isExpanded)}
        className="chat-thinking-header"
      >
        <span className="chat-thinking-title">
          {isComplete ? `Thought process${formattedTime}` : `Thinking...${formattedTime}`}
        </span>
        <ChevronDown
          size={14}
          style={{
            transform: isExpanded ? "rotate(180deg)" : "rotate(0deg)",
            transition: "transform 0.2s ease",
          }}
        />
      </button>
      {isExpanded && (
        <div className="chat-thinking-content">
          {reasoning}
        </div>
      )}
    </div>
  );
}

const messageContainsImage = (message) => (
  Array.isArray(message?.content) &&
  message.content.some((item) => item?.type === "image_url" && item?.image_url?.url)
);

const emptyThread = [];

function TextChat({ 
  specs, 
  showAlert, 
  showConfirm, 
  textSettings, 
  recommendationChoice,
  setTextSettings, 
  setActiveModel, 
  setServerRunning,
  conversations,
  historySession,
  generating,
  isRemoved,
  activeConversationId,
  setActiveConversationId,
  saveConversationState,
  setIsLlmLoaded,
  setActiveTab,
  onThreadChange,
  home, newChat, openLibrary, recentSources, rememberSource, libraryQuestion, clearReadingHistory,
  visible = true,
  reading, closeReader, leaveReader,
  sidebarVisible = true,
  onToggleSidebar
}) {
  const formatGenerationTime = (seconds) => {
    const value = Number(seconds) || 0;
    if (value < 1) return `${Math.round(value * 1000)} ms`;
    return `${value.toFixed(value < 10 ? 2 : 1)} s`;
  };

  const [models, setModels] = useState([]);
  const [preference, setPreference] = useState(undefined);
  const [loading, setLoading] = useState(null);
  const [startError, setStartError] = useState("");
  const [cancelled, setCancelled] = useState(false);
  const [progress, setProgress] = useState("");
  const loadController = useRef(null);
  const startup = useRef(true);
  const submitting = useRef(false);
  const [inventoryError, setInventoryError] = useState("");
  const inventoryVersion = useRef(0);
  const [status, setStatus] = useState({ ready: false, running: false, settings: {} });
  const selectedModel = status.ready ? status.settings?.model : "";
  const [threadMessages, setMessages] = useState([]);
  const messages = home ? emptyThread : threadMessages;
  // Home starts a fresh conversation without replacing the thread Chat resumes.
  const [search, setSearch] = useState(false);
  const [searchDraft, setSearchDraft] = useState("");
  const homeInput = useState("");
  const chatInput = useState("");
  const [input, setInput] = home ? homeInput : chatInput;
  const [, setChatInput] = chatInput;
  const [dictating, setDictating] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const chatVisible=visible || !!reading;
  const [useWebSearch, setUseWebSearch] = useState(false);
  const [offline, setOffline] = useState(() => navigator.onLine === false);
  const evidence = useRef(new WeakMap());
  useEffect(() => {
    const sync = () => {
      setOffline(navigator.onLine === false);
      if (navigator.onLine === false) setUseWebSearch(false);
    };
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    sync();
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);
  const [showLibrary, setShowLibrary] = useState(false);
  const [libraryIds, setLibraryIds] = useState([]);
  const [hybridSearch, setHybridSearch] = useState(false);
  useEffect(() => { setHybridSearch(false); }, [activeConversationId, home, newChat]);
  const [sourceMode, setSourceMode] = useState("automatic");
  const needsSources = !useWebSearch && sourceMode === "manual" && !libraryIds.length;
  const [retry, setRetry] = useState(null);
  const retryDialog = useRef(null);
  useEffect(() => {
    if (retry && !retryDialog.current.open) retryDialog.current.showModal();
  }, [retry]);
  useEffect(() => { setRetry(null); }, [activeConversationId, home, visible, newChat]);
  const [webTimeFilter, setWebTimeFilter] = useState("any");
  const [loadingModel, setLoadingModel] = useState(null);
  const [tokenUsage, setTokenUsage] = useState({
    prompt_tokens: 0,
    completion_tokens: 0,
    total_tokens: 0
  });

  useEffect(() => {
    if (setIsLlmLoaded) {
      setIsLlmLoaded(status.ready ? (status.settings?.model || true) : false);
    }
  }, [status.ready, status.settings?.model, setIsLlmLoaded]);

  const estimateTokens = (text) => {
    const value = String(text || "").trim();
    if (!value) return 0;
    const wordCount = value.split(/\s+/).filter(Boolean).length;
    return Math.max(wordCount, Math.ceil(value.length / 4));
  };

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  const getAutoMaxResponseTokens = (promptTokens, thinkingEnabled, settings) => {
    const contextLimit = Number(settings?.contextSize || textSettings?.contextSize || 4096);
    const safetyBuffer = thinkingEnabled ? 768 : 512;
    const preferredMinimum = thinkingEnabled ? 512 : 256;
    const available = contextLimit - promptTokens - safetyBuffer;
    if (available <= 0) return 64;
    return clamp(available, Math.min(preferredMinimum, available), 4096);
  };
  
  const bottomRef = useRef(null);
  const textareaRef = useRef(null);
  const completedDownloadRef = useRef("");
  const switching = useRef(false);
  // Ignore status requests that began before a model switch or reload.
  const statusVersion = useRef(0);
  const cancelLoad = useRef(false);
  const [unloadPending, setUnloadPending] = useState(false);
  const chatMessagesRef = useRef(null);
  const prevMessagesLengthRef = useRef(0);
  const followGenerationRef = useRef(false);
  const abortControllerRef = useRef(null);
  // rAF batching: accumulate token updates and flush once per frame
  const tokenBufferRef = useRef(null);
  const rafRef = useRef(null);
  // Debounced stats: only update stats pill every 250ms
  const statsDebounceRef = useRef(null);

  const homeFiles = useState([]);
  const chatFiles = useState([]);
  const [attachments, setAttachments] = home ? homeFiles : chatFiles;
  const [, setChatFiles] = chatFiles;
  useLayoutEffect(() => {
    setChatInput("");
    setChatFiles([]);
  }, [activeConversationId, newChat]);
  useLayoutEffect(() => {
    setUseWebSearch(false);
    setShowLibrary(false);
  }, [home, activeConversationId, newChat]);
  const fileInputRef = useRef(null);
  useEffect(() => {
    if (!libraryQuestion) return;
    const { title, library, scope } = libraryQuestion;
    setSearch(false);
    setUseWebSearch(false);
    setSourceMode("manual");
    setLibraryIds([library]);
    setHybridSearch(false);
    setInput(libraryQuestion.website || libraryQuestion.entireCollection ? `Search “${scope}” for information about ` :
      `Using “${scope}”, what does “${title}” say about `);
    // The composer is already mounted unless Home was in library search mode.
    if (textareaRef.current) {
      textareaRef.current.focus();
      return;
    }
    const frame = requestAnimationFrame(() => textareaRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [libraryQuestion]);
  const supportsVision = Boolean(status.ready && status.settings?.supportsVision);
  const supportsThinking = Boolean(status.ready && status.settings?.supportsThinking);
  const deepThinkEnabled = status.ready
    ? status.settings?.enableThinking === true
    : textSettings?.enableThinking === true;
  const visionStatus = status.settings?.visionStatus || "Image input requires a matching mmproj projector file.";

  const resizeComposerInput = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    const maxHeight = 200;
    textarea.style.height = "auto";
    textarea.style.height = `${Math.min(textarea.scrollHeight, maxHeight)}px`;
    textarea.style.overflowY = textarea.scrollHeight > maxHeight ? "auto" : "hidden";
  }, []);

  useLayoutEffect(() => {
    resizeComposerInput();
  }, [input, resizeComposerInput, visible, home, search, loadingModel]);

  const isImage = (file) => {
    return /\.(jpe?g|png|webp)$/i.test(file.name) || file.type.startsWith("image/");
  };

  const isTextFile = (file) => {
    return /\.(txt|md|csv|js|jsx|ts|tsx|py|json|css|html|java|cpp|c|h|rs|go|sh|bat|xml|yaml|yml)$/i.test(file.name) || file.type.startsWith("text/");
  };

  const optimizeImageForVision = (file, maxSide = 1024, quality = 0.92) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Could not read ${file.name}`));
    reader.onload = () => {
      const originalDataUrl = reader.result;
      const img = new Image();
      img.onerror = () => reject(new Error(`Could not decode ${file.name}`));
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const width = Math.max(1, Math.round(img.width * scale));
        const height = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(img, 0, 0, width, height);
        const sendDataUrl = canvas.toDataURL("image/jpeg", quality);
        resolve({
          previewDataUrl: originalDataUrl,
          sendDataUrl,
          originalWidth: img.width,
          originalHeight: img.height,
          width,
          height,
        });
      };
      img.src = originalDataUrl;
    };
    reader.readAsDataURL(file);
  });

  const handleFileChange = (e) => {
    const files = Array.from(e.target.files);
    if (!files || files.length === 0) return;

    files.forEach((file) => {
      if (isImage(file)) {
        if (!supportsVision) {
          showAlert({
            title: "Vision Model Required",
            message: "To attach images, please select and load a multimodal/vision model with an mmproj file.",
            danger: true,
          });
          return;
        }
        optimizeImageForVision(file)
          .then((image) => {
            setAttachments((prev) => [
              ...prev,
              {
                id: Math.random().toString(36).substring(7),
                file,
                type: "image",
                name: file.name,
                dataUrl: image.previewDataUrl,
                sendDataUrl: image.sendDataUrl,
                width: image.width,
                height: image.height,
                originalWidth: image.originalWidth,
                originalHeight: image.originalHeight,
              },
            ]);
          })
          .catch((err) => {
            showAlert({ title: "Image Error", message: err.message || String(err), danger: true });
          });
      } else if (isTextFile(file)) {
        const reader = new FileReader();
        reader.onload = (event) => {
          setAttachments((prev) => [
            ...prev,
            {
              id: Math.random().toString(36).substring(7),
              file,
              type: "document",
              name: file.name,
              content: event.target.result,
            },
          ]);
        };
        reader.readAsText(file);
      } else if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") {
        extractPdfText(file)
          .then((text) => {
            if (!text.trim()) {
              throw new Error(`"${file.name}" has no extractable text (it may be a scanned image). Export the pages as images and attach those to a vision model instead.`);
            }
            setAttachments((prev) => [
              ...prev,
              {
                id: Math.random().toString(36).substring(7),
                file,
                type: "document",
                name: file.name,
                content: text,
              },
            ]);
          })
          .catch((err) => {
            showAlert({ title: "PDF Error", message: err.message || String(err), danger: true });
          });
      } else {
        showAlert({
          title: "Unsupported File",
          message: `File "${file.name}" is not supported. Please select an image (JPEG, PNG, WEBP), a PDF, or a text/code file.`,
          danger: true,
        });
      }
    });

    e.target.value = "";
  };

  const buildTextStartOptions = (settings) => ({
    threads: settings?.threads || specs?.cpu_cores_physical || 4,
    contextSize: settings?.contextSize ?? 0,
    gpuLayers: settings?.gpuLayers ?? -1,
    enableThinking: settings?.enableThinking === true,
    flashAttn: settings?.flashAttn,
    cacheTypeK: settings?.cacheTypeK,
    cacheTypeV: settings?.cacheTypeV,
    mlock: settings?.mlock,
    mmap: settings?.mmap,
    cachePrompt: settings?.cachePrompt,
    defragThold: settings?.defragThold,
    batchSize: settings?.batchSize,
    ubatchSize: settings?.ubatchSize,
    performanceProfile: settings?.performanceProfile,
    preferredBackend: settings?.preferredBackend,
  });

  const handleThinkingToggle = async () => {
    if (isBusy || switching.current) return;
    const enabled = !deepThinkEnabled;
    const nextSettings = { ...textSettings, enableThinking: enabled };

    if (!status.ready || !status.settings?.model) {
      setTextSettings(nextSettings);
      return;
    }

    const reload = await showConfirm({
      title: enabled ? "Reload With DeepThink?" : "Reload Without DeepThink?",
      message: "Changing DeepThink requires reloading the text model before it affects new replies. Reload now, or skip and keep the currently loaded model as-is?",
      confirmLabel: "Reload",
      cancelLabel: "Skip",
    });
    if (!reload) return;

    setIsBusy(true);
    try {
      switching.current = true;
      statusVersion.current++;
      const result = await startLlm(status.settings.model, buildTextStartOptions(nextSettings));
      setTextSettings(nextSettings);
      setStatus({ ...result, running: true });
    } catch (err) {
      setStatus(await getLlmStatus().catch(() => ({ ready: false, settings: {} })));
      showAlert({ title: "Text Model Reload Failed", message: err.message || String(err), danger: true });
    } finally {
      switching.current = false;
      setIsBusy(false);
    }
  };

  // Load conversation messages when activeConversationId changes
  useEffect(() => {
    if (isBusy) return;
    const conv = conversations.find(c => c.id === activeConversationId);
    if (conv) {
      setMessages(conv.messages);
      const total = conv.messages.reduce((sum, m) => {
        const text = Array.isArray(m.content)
          ? m.content.map(c => c.text || "").join(" ")
          : (m.content || "");
        return sum + estimateTokens(text) + estimateTokens(m.reasoning || "");
      }, 0);
      setTokenUsage({
        prompt_tokens: Math.round(total * 0.7),
        completion_tokens: Math.round(total * 0.3),
        total_tokens: total
      });
    } else {
      setMessages([]);
      setTokenUsage({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 });
    }
  }, [activeConversationId, conversations, isBusy]);

  const refreshModels = useCallback(async () => {
    const version = ++inventoryVersion.current;
    try {
      const inventory = await getTextInventory();
      if (version !== inventoryVersion.current) return;
      setInventoryError("");
      setPreference(inventory.preference);
      setLoading(inventory.loading);
      setModels(inventory.models.filter(model => model.eligibility?.manual ?? (!model.isProjector && !model.linkedFrom && !model.missing)));
    } catch (error) {
      if (version !== inventoryVersion.current) return;
      setModels([]);
      setInventoryError(error.message || "Model storage unavailable.");
    }
  }, []);

  const refresh = useCallback(async () => {
    const version = statusVersion.current;
    const [nextStatus] = await Promise.all([getLlmStatus(), refreshModels()]);
    if (!switching.current && version === statusVersion.current) setStatus(nextStatus);
  }, [refreshModels]);

  useEffect(() => {
    if (!chatVisible) return;
    refresh().catch(() => {});
    const timer = setInterval(() => {
      if (switching.current) return;
      const version = statusVersion.current;
      getLlmStatus().then((nextStatus) => {
        if (!switching.current && version === statusVersion.current) setStatus(nextStatus);
      }).catch(() => {});
      getDownloadProgress().then((state) => {
        if (state.kind === "text" && (state.active || state.error || state.progress === 100)) {
          const completionKey = `${state.filename || ""}:${state.downloadedBytes || 0}`;
          if (!state.active && !state.error && completedDownloadRef.current !== completionKey) {
            completedDownloadRef.current = completionKey;
            refresh().catch(() => {});
          }
        }
      }).catch(() => {});
    }, 1500);
    return () => clearInterval(timer);
  }, [refresh, chatVisible]);

  // Recheck available memory and the saved selection after a top-bar unload.
  const wasReady = useRef(false);
  useEffect(() => {
    if (wasReady.current && !status.ready && chatVisible && !switching.current) refreshModels();
    wasReady.current = status.ready;
  }, [status.ready, chatVisible, refreshModels]);

  const handleStopGeneration = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  };

  useEffect(() => {
    // Track the length even while the thread is unmounted (home screen), so the
    // first message of a new or cleared chat is detected correctly
    const len = messages.length;
    const prevLen = prevMessagesLengthRef.current;
    prevMessagesLengthRef.current = len;

    const container = chatMessagesRef.current;
    if (!container) return;

    const lastMessage = messages[len - 1];
    const isNewUserMessage = len > prevLen && lastMessage?.role === "user";
    const isOpeningConversation = prevLen === 0 && len > 0;

    // Scroll only the message list. scrollIntoView() also scrolls every scrollable
    // ancestor, which pushed the header and composer off screen while streaming.
    // Follow new text only while the reader is at the bottom (see handleMessagesScroll),
    // so scrolling up during generation is never pulled back down.
    if (isNewUserMessage || isOpeningConversation) followGenerationRef.current = true;
    if (followGenerationRef.current) {
      container.scrollTo({ top: container.scrollHeight });
    }
  }, [messages, isBusy, loadingModel]);

  // Lets the app hide its top bar while a conversation is on screen
  useEffect(() => {
    onThreadChange?.(messages.length > 0 && !loadingModel);
  }, [messages.length, loadingModel, onThreadChange]);

  const handleMessagesScroll = (event) => {
    const container = event.currentTarget;
    const distanceFromBottom = container.scrollHeight - container.scrollTop - container.clientHeight;
    followGenerationRef.current = distanceFromBottom <= 24;
  };

  const advice = useModelAdvice(chatVisible && !loadingModel && !status.running && !isBusy, models, selectedModel, textSettings, recommendationChoice[0]);
  const candidate = models.find(model => model.filename === advice.report?.startupRanking?.[0]);
  const previous = models.find(model => model.filename === preference?.filename);
  const savedFit = previous && advice.rowFor(previous);
  const showFit = !status.ready && !status.running && !inventoryError && fitAdvisory(previous, savedFit);
  const adjustment = showFit && draftAdjustment(savedFit);
  const manual = loading?.mode === "manual";
  // A pending question belongs to the draft and thread it came from.
  useEffect(() => () => {
    if (submitting.current) loadController.current?.abort();
  }, [home, activeConversationId, newChat, visible]);

  async function ensureReady({ preload = false, adjustment } = {}) {
    if (switching.current || isBusy || !loading) return;
    if (status.ready && !loading.minutes) {
      if (preference && preference.filename !== selectedModel) {
        setStartError("The active model differs from your selection. Choose a model to continue.");
        return;
      }
      return status;
    }
    switching.current = true;
    statusVersion.current++;
    const controller = loadController.current = new AbortController();
    const { signal } = controller;
    setStartError("");
    setCancelled(false);
    try {
      const current = await getLlmStatus();
      signal.throwIfAborted();
      if (current.ready) {
        setStatus(current);
        if (preference && preference.filename !== current.settings.model) throw Error("Model changed. Check the selector.");
        return current;
      }
      // An idle timer can release the worker between two UI polls.
      setStatus(current);
      if (manual && submitting.current) return;
      setIsBusy(true);
      setLoadingModel(previous?.filename || candidate?.filename || "Checking memory");
      const report = await getModelFit(advice.request, signal);
      const result = await startPreferred({
        report, models, preference, fallback: loading.fallback, signal, preload, adjustment,
        async start(filename, options, verify) {
          setLoadingModel(filename);
          const notice = options.modelFallback ? "Trying a fallback model. " : "";
          setProgress(notice);
          if (verify) {
            const files = await verifyModel(filename, signal, ({ bytes, total }) => {
              setProgress(notice + "Checking files " + Math.floor(100 * bytes / (total || 1)) + "%");
            });
            if (!files.length || files.some(file => file.status !== "match")) throw Error("Model verification failed. Check files in Models.");
            setProgress(notice);
            signal.throwIfAborted();
          }
          return startLlm(filename, { ...buildTextStartOptions(textSettings), ...options, onDemand: true, signal });
        },
      });
      signal.throwIfAborted();
      if (!result && preload) return;
      if (!result.ready) throw Error("Check the model in Models and retry.");
      setStatus({ ...result, running: true });
      return result;
    } catch (error) {
      if (signal.aborted) setCancelled(true);
      else if (error.code === "CPU_RETRY_AVAILABLE" || /out of memory|allocation failed/i.test(error.message)) {
        setStartError("Free some memory or choose a smaller model. You can also try CPU only in Settings.");
      } else setStartError(error.message);
      await refreshModels();
    } finally {
      switching.current = false;
      setLoadingModel(null);
      setProgress("");
      setIsBusy(false);
      loadController.current = null;
    }
  }

  useEffect(() => {
    if (!loading || !startup.current) return;
    startup.current = false;
    if (loading.mode === "preload" && !status.ready && !status.running) ensureReady({ preload: true });
  }, [loading]);

  const handleModelChange = async (filename, advice) => {
    const confirmChange=reading ? ({title,message})=>window.confirm(title+"\n"+message) : showConfirm;
    const notifyChange=reading ? ({title,message})=>window.alert(title+"\n"+message) : showAlert;
    if (isBusy || switching.current) return;
    const model = models.find(item => item.filename === filename);
    if (filename && filename !== "automatic" && !model) return;
    switching.current = true;
    statusVersion.current++;
    setStartError("");
    setCancelled(false);
    let loadedSelection = false;
    try {
      if (filename && filename === selectedModel) {
        await loadingPreferences({ activeModel: filename });
        await refreshModels();
        return;
      }
      if (filename === "automatic") {
        if (preference && status.ready) {
          await stopLlm();
          setStatus({ ready: false, settings: {} });
        }
        await loadingPreferences({ automatic: true });
        await refreshModels();
        return;
      }
      if (model) {
        const warnings = switchWarnings(model, {
          images: messages.some(messageContainsImage) || attachments.some(a => a.type === "image"),
          tokens: contextUsed + estimateTokens(input),
          contextSize: advice?.settings.contextSize ?? textSettings?.contextSize,
        });
        const image = await getBackendStatus().catch(() => null);
        if (image?.ready) warnings.push("The image generation model will be unloaded to free memory.");
        if (warnings.length && !await confirmChange({
          title: "Load " + modelName(model) + "?",
          message: warnings.join("\n\n"),
          confirmLabel: "Load model",
          danger: Boolean(model.eligibility?.warning),
        })) return;

        setIsBusy(true);
        loadController.current = new AbortController();
        loadController.current.manualSwitch = true;
        setLoadingModel(filename);
        const suggested = await checkedOptions(advice, filename, getModelFit);
        if (cancelLoad.current) return;
        if (image?.ready) {
          await stopServer();
          setServerRunning?.(false);
        }
        const result = await loadSelection(startLlm, filename,
          { ...buildTextStartOptions(textSettings), ...suggested, signal: loadController.current.signal, reviewedWarning: model.eligibility?.warning },
          confirmChange, () => cancelLoad.current);
        if (!result) {
          await refreshModels();
          setStatus(await getLlmStatus());
          return;
        }
        loadedSelection = result.ready;
        if (cancelLoad.current) return;
        setStatus({ ...result, running: true });
        await refreshModels();
        if (result.warning) notifyChange({ title: "Model loaded", message: result.warning });
        else if (contextUsed + estimateTokens(input) >= result.settings.contextSize) {
          notifyChange({ title: "Chat may be too long", message: "The loaded context is smaller than this estimated chat. Increase context in Settings or start a new chat. Your history is still here." });
        }
      } else {
        setIsBusy(true);
        const { warning } = await stopLlm({ manual: true });
        if (warning) notifyChange({ title: "Model unloaded", message: warning });
        setStatus({ ready: false, running: false, settings: {} });
      }
    } catch (err) {
      setStatus(await getLlmStatus().catch(() => ({ ready: false, settings: {} })));
      await refreshModels();
      if (!cancelLoad.current) setStartError(err.message);
      if (!cancelLoad.current) notifyChange({
        title: filename === "automatic" ? "Could not switch to Automatic" :
          model ? "Could not load " + modelName(model) : "Could not unload model",
        message: err.message || String(err), danger: true,
      });
    } finally {
      loadController.current = null;
      if (cancelLoad.current) {
        // A failed switch can leave the previous model running.
        if (loadedSelection) await stopLlm({ manual: true }).catch(() => {});
        await refreshModels();
        setStatus(await getLlmStatus().catch(() => ({ ready: false, settings: {} })));
        cancelLoad.current = false;
        setUnloadPending(false);
      }
      switching.current = false;
      setLoadingModel(null);
      setIsBusy(false);
    }
  };

  const handleCancelLlmLoad = () => {
    setCancelled(true);
    loadController.current?.abort();
    if (!loadController.current?.manualSwitch) return;
    cancelLoad.current = true;
    setUnloadPending(true);
  };

  const resume = id => {
    setActiveConversationId(id);
    setActiveTab("chat");
  };

  const sendMessage = async (repeat = null) => {
    if (submitting.current) return;
    submitting.current = true;
    try { await submit(repeat); } finally { submitting.current = false; }
  };

  const submit = async repeat => {
    const text = repeat ? repeat.question : input.trim();
    const files = repeat ? [] : attachments;
    if (!repeat && needsSources) {
      setShowLibrary(true);
      return;
    }
    const sources = repeat ? repeat.ids : sourceMode === "manual" ? libraryIds : [];
    const online = !repeat && useWebSearch;
    const automatic = !repeat && !online && !files.length && sourceMode === "automatic";
    // Append a new exchange without feeding the old answer or later turns
    // back as evidence. Leave the current composer and its files untouched.
    const history = repeat ? messages.slice(0, repeat.index - 1) : messages;
    if (repeat && (!sources.length || messages[repeat.index] !== repeat.answer)) return;
    const hasAttachments = files.length > 0;
    if (!historySession || dictating || (!text && !hasAttachments) || isBusy || switching.current || !loading || (manual && !status.ready)) return;
    const ready = await ensureReady();
    if (!ready) return;
    const selectedModel = ready.settings.model;
    const supportsVision = ready.settings.supportsVision;
    const deepThinkEnabled = ready.settings.enableThinking;
    if (!home && isRemoved(activeConversationId)) return;
    if (!supportsVision && files.some(a => a.type === "image")) {
      showAlert({ title: "Image attached", message: "Choose a model with Images or remove the image before sending." });
      return;
    }
    // Only the editable draft seeds a one-shot query. Do this before adding
    // attachments, creating the chat or clearing the draft so Cancel is safe.
    let webQuery;
    if (online) {
      let query = text.slice(0, 300);
      const confirmed = await showConfirm({
        title: "Search the web?",
        message: <>
          DuckDuckGo receives the text below. {brand.name} may also visit result pages.
          <label className="web-query-review">Search text
            <textarea autoFocus spellCheck={false} autoComplete="off" rows={4} maxLength={300}
              defaultValue={query} onChange={e => { query = e.target.value; }} />
          </label>
          Your original message, attachments and chat history stay local unless you include their text above.
        </>,
        confirmLabel: "Search online",
      });
      if (!confirmed) return;
      if (navigator.onLine === false) {
        setUseWebSearch(false);
        await showAlert({ title: "Offline", message: "No search sent. Your draft is still here." });
        return;
      }
      webQuery = query.trim();
      if (!webQuery) {
        await showAlert({ title: "No search sent", message: "Enter search text or turn off Web to chat locally." });
        return;
      }
      setUseWebSearch(false);
    }
    setShowLibrary(false);
    if (repeat) setRetry(null);
    else setHybridSearch(false);

    let convId = home ? null : activeConversationId;
    let isNew = false;
    if (!convId || !conversations.some(c => c.id === convId)) {
      convId = "chat_" + crypto.randomUUID();
      resume(convId);
      isNew = true;
    }

    // Delimited context blocks for document attachments
    let documentContext = "";
    files.filter(att => att.type === "document").forEach((att) => {
      documentContext += `\n[Attached File: ${att.name}]\n${att.content}\n`;
    });

    const imageAttachments = files.filter(att => att.type === "image");
    const conversationHasImage = supportsVision && history.some(messageContainsImage);
    const requestHasImage = imageAttachments.length > 0 || conversationHasImage;
    const visionInstruction = requestHasImage
      ? "For images in this conversation: answer in natural language, describe the actual image content, and read visible text carefully when relevant. If the user asks a follow-up like \"what is this\" or \"explain\", treat it as referring to the most recent image unless they say otherwise. Do not output raw JSON, arrays, bounding boxes, OCR layout objects, UI class names, or detection labels unless the user explicitly asks for that format."
      : "";
    const requestText = imageAttachments.length > 0
      ? (text && text !== "?" ? text : "Describe what is visible in the image.")
      : text;
    const displayText = text || (imageAttachments.length > 0 ? "Describe what is visible in the image." : "");
    const requestCombinedText = [
      requestText,
      documentContext,
    ].filter(Boolean).join("\n\n").trim();
    const displayCombinedText = documentContext
      ? [displayText, documentContext].filter(Boolean).join("\n\n").trim()
      : displayText;

    let userMessageContent;
    let requestUserMessageContent;
    if (imageAttachments.length > 0) {
      userMessageContent = [
        {
          type: "text",
          text: displayCombinedText
        },
        ...imageAttachments.map((img) => ({
          type: "image_url",
          image_url: {
            url: img.dataUrl
          }
        }))
      ];
      requestUserMessageContent = [
        {
          type: "text",
          text: requestCombinedText
        },
        ...imageAttachments.map((img) => ({
          type: "image_url",
          image_url: {
            url: img.sendDataUrl || img.dataUrl
          }
        }))
      ];
    } else {
      userMessageContent = displayCombinedText;
      requestUserMessageContent = requestCombinedText;
    }

    const nextMessages = [...messages, { role: "user", content: userMessageContent }];
    const requestConversationMessages = [...historyForModel(history, supportsVision), { role: "user", content: requestUserMessageContent }];
    followGenerationRef.current = true;
    setMessages(nextMessages);
    if (home) setAttachments([]);
    if (!repeat) setInput("");
    setIsBusy(true);

    generating.current = convId;
    const displayTitleText = text || (imageAttachments.length > 0 ? "Sent Image" : "Sent File");
    // Keep the full first line; the sidebar truncates visually
    const firstTitle = isNew ? displayTitleText.split("\n")[0].slice(0, 80) : null;
    saveConversationState(convId, nextMessages, selectedModel, firstTitle);

    const requestStartedAt = performance.now();
    setMessages([...nextMessages, {
      role: "assistant",
      content: "",
      generationStats: { status: "starting", tokens: 0, tokensPerSecond: 0, seconds: 0, vision: requestHasImage, web: online, library: sources.length > 0, automatic },
    }]);

    const controller = new AbortController();
    abortControllerRef.current = controller;
    let assistantText = "";
    let assistantReasoning = "";

    try {
      const systemPrompt = textSettings?.systemPrompt || "You are a helpful local AI assistant.";
      const combinedSystemPrompt = [
        systemPrompt.trim(),
        visionInstruction,
      ].filter(Boolean).join("\n\n");
      const requestMessages = [
        ...(combinedSystemPrompt ? [{ role: "system", content: combinedSystemPrompt }] : []),
        ...requestConversationMessages,
      ];
      const promptTokenEstimate = requestMessages.reduce((sum, message) => {
        const messageText = Array.isArray(message.content)
          ? message.content.map((item) => item.text || "").join(" ")
          : (message.content || "");
        return sum + estimateTokens(messageText);
      }, 0);
      setTokenUsage({
        prompt_tokens: promptTokenEstimate,
        completion_tokens: 0,
        total_tokens: promptTokenEstimate,
      });

      let rawAssistantText = "";
      let streamedTokens = 0;
      let firstTokenAt = null;
      let thinkingStartedAt = null;
      let thinkingEndedAt = null;
      let thinkingDuration = 0;

      const thinkingEnabled = deepThinkEnabled;
      const manualMaxTokens = textSettings?.maxTokens || 1024;
      const effectiveMaxTokens = textSettings?.responseTokenMode === "manual"
        ? (thinkingEnabled ? Math.max(manualMaxTokens, 1024) : manualMaxTokens)
        : getAutoMaxResponseTokens(promptTokenEstimate, thinkingEnabled, ready.settings);

      const response = await streamChatWithLlm(requestMessages, {
        expectedModel: selectedModel,
        historySession,
        temperature: textSettings?.temperature || 0.7,
        maxTokens: effectiveMaxTokens,
        topP: textSettings?.topP,
        topK: textSettings?.topK,
        minP: textSettings?.minP,
        repeatPenalty: textSettings?.repeatPenalty,
        seed: textSettings?.seed,
        enableThinking: thinkingEnabled,
        useWeb: online,
        webQuery,
        libraryIds: sources,
        hybridSearch: sources.some(id => id.startsWith("soma:")) && (repeat ? repeat.hybrid : hybridSearch),
        autoSources: automatic,
        timeFilter: webTimeFilter,
        signal: controller.signal,
      }, (_token, fullText, _reasoningToken, fullReasoning) => {
        const now = performance.now();
        if (streamedTokens === 0) {
          firstTokenAt = now;
        }
        streamedTokens += 1;
        const generationSeconds = firstTokenAt
          ? Math.max(0.05, (now - firstTokenAt) / 1000)
          : Math.max(0.05, (now - requestStartedAt) / 1000);
        
        rawAssistantText = fullText;
        const processed = processMessageContent(fullText, fullReasoning);
        assistantText = processed.content;
        assistantReasoning = processed.reasoning;

        // Calculate thinking duration
        if (processed.reasoning && !thinkingStartedAt) {
          thinkingStartedAt = now;
        }
        if (processed.content && thinkingStartedAt && !thinkingEndedAt) {
          thinkingEndedAt = now;
          thinkingDuration = (thinkingEndedAt - thinkingStartedAt) / 1000;
        }
        const currentThinkingDuration = thinkingEndedAt 
          ? thinkingDuration 
          : (thinkingStartedAt ? (now - thinkingStartedAt) / 1000 : 0);

        // Debounced stats update: only update stats every 250ms for smoother UI
        // while text still updates per-frame via rAF batching
        const currentStats = {
          status: "streaming",
          tokens: streamedTokens,
          tokensPerSecond: streamedTokens / generationSeconds,
          seconds: (now - requestStartedAt) / 1000,
        };
        // rAF batching: accumulate updates and flush once per frame (~16ms)
        // This reduces React re-renders from N per token to ~60/sec
        tokenBufferRef.current = {
          content: processed.content,
          reasoning: processed.reasoning,
          thinkingDuration: currentThinkingDuration,
          stats: currentStats,
        };

        if (!rafRef.current) {
          rafRef.current = requestAnimationFrame(() => {
            const buffer = tokenBufferRef.current;
            if (buffer) {
              setMessages((prev) => {
                const updated = [...prev];
                if (updated.length > 0 && updated[updated.length - 1].role === "assistant") {
                  updated[updated.length - 1] = {
                    ...updated[updated.length - 1],
                    content: buffer.content,
                    reasoning: buffer.reasoning,
                    thinkingDuration: buffer.thinkingDuration,
                    generationStats: buffer.stats,
                  };
                }
                return updated;
              });
              tokenBufferRef.current = null;
            }
            rafRef.current = null;
          });
        }
      });

      const completedAt = performance.now();
      let finalThinkingDuration = thinkingDuration;
      if (thinkingStartedAt && !thinkingEndedAt) {
        thinkingEndedAt = completedAt;
        finalThinkingDuration = (thinkingEndedAt - thinkingStartedAt) / 1000;
      }

      const exactTokens = Number(response.timings?.predicted_n) || streamedTokens;
      const backendTotalMs = Number(response.timings?.prompt_ms || 0) + Number(response.timings?.predicted_ms || 0);
      const exactSeconds = backendTotalMs > 0
        ? backendTotalMs / 1000
        : (completedAt - requestStartedAt) / 1000;
      const exactTokensPerSecond = Number(response.timings?.predicted_per_second)
        || (exactTokens / Math.max(0.001, exactSeconds));
      const generationStats = {
        status: "complete",
        general: !online && !sources.length && !response.webSources?.length,
        autoSources: response.autoSources,
        attachment: hasAttachments,
        web: online,
        library: !!sources.length || response.autoSources?.outcome === "matched",
        selectionCount: response.autoSources?.count ?? new Set(sources).size,
        tokens: exactTokens,
        tokensPerSecond: exactTokensPerSecond,
        seconds: exactSeconds,
        finishReason: response.finishReason || null,
        truncated: response.finishReason === "length",
      };
      
      const processed = processMessageContent(response.content || rawAssistantText || assistantText, response.reasoningContent || assistantReasoning);
      // Keep retrieval details out of saved history and subsequent prompts.
      if (response.libraryContext && response.webSources) {
        evidence.current.set(response.webSources, response.libraryContext);
      }
      const finalMessages = [...nextMessages, {
        role: "assistant",
        content: processed.content,
        reasoning: processed.reasoning,
        thinkingDuration: finalThinkingDuration,
        generationStats,
        webSources: response.webSources || [],
        libraryWarnings: response.libraryWarnings || [],
      }];
      setMessages(finalMessages);
      saveConversationState(convId, finalMessages, selectedModel);
      const finalCompletionEstimate = Math.max(
        exactTokens,
        estimateTokens(processed.content) + estimateTokens(processed.reasoning)
      );
      const finalUsageEstimate = {
        prompt_tokens: promptTokenEstimate,
        completion_tokens: finalCompletionEstimate,
        total_tokens: promptTokenEstimate + finalCompletionEstimate,
      };
      setTokenUsage(response.usage
        ? {
            prompt_tokens: Math.max(Number(response.usage.prompt_tokens) || 0, finalUsageEstimate.prompt_tokens),
            completion_tokens: Math.max(Number(response.usage.completion_tokens) || 0, finalUsageEstimate.completion_tokens),
            total_tokens: Math.max(Number(response.usage.total_tokens) || 0, finalUsageEstimate.total_tokens),
          }
        : finalUsageEstimate
      );
      
      // Clean up attached files on success
      if (!repeat) setAttachments([]);
    } catch (err) {
      if (err.name === "AbortError") {
        // Use the latest streamed text even if its animation frame hasn't run.
        const updated = assistantText || assistantReasoning ? [...nextMessages, {
          role: "assistant", content: assistantText, reasoning: assistantReasoning,
          generationStats: { status: "complete" },
        }] : nextMessages;
        setMessages(updated);
        saveConversationState(convId, updated, selectedModel);
      } else {
        const finalMessages = [...nextMessages, { role: "assistant", content: `Error: ${err.message}`, error: true }];
        setMessages(finalMessages);
        saveConversationState(convId, finalMessages, selectedModel);
      }
    } finally {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      tokenBufferRef.current = null;
      generating.current = null;
      setIsBusy(false);
      abortControllerRef.current = null;
      setTimeout(() => {
        followGenerationRef.current = false;
      }, 250);
    }
  };

  const handleClearChat = () => {
    setMessages([]);
    setTokenUsage({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 });
    if (activeConversationId) {
      saveConversationState(activeConversationId, [], selectedModel);
    }
  };

  const hasMessages = messages.length > 0;
  // Shows what is actually loaded, not just what was last chosen
  const contextMax = status.settings?.contextSize || 4096;
  const contextUsed = home ? 0 : tokenUsage.total_tokens || 0;
  const contextPercent = Math.min(100, Math.round((contextUsed / contextMax) * 100));
  const composerPlaceholder = dictating ? "Your words will appear here for review" : home ? "What would you like to know?" : "Ask anything";

  const homeSuggestions = [
    ...(status.ready ? [
      { Icon: PenLine, label: "Write a professional email to reschedule a meeting", onClick: () => setInput("Write a professional email to reschedule a meeting") },
      { Icon: Lightbulb, label: "Explain how transformers work in simple terms", onClick: () => setInput("Explain how transformers work in simple terms") },
    ] : []),
    features.imageGeneration && { Icon: ImageIcon, label: "Create an image", onClick: () => setActiveTab?.("generator") },
    features.standaloneTranscription && { Icon: Mic, label: "Transcribe a recording", onClick: () => setActiveTab?.("speech") },
    features.standaloneSpeech && { Icon: AudioLines, label: "Turn text into speech", onClick: () => setActiveTab?.("tts") },
  ].filter(Boolean);

  const activeName = modelName(models.find(model => model.filename === selectedModel) || { filename: selectedModel });
  const readyLabel = status.ready ? ["AI ready", activeName, status.settings.backendMode].filter(Boolean).join(" · ") : "";
  const fallbackModel = status.ready && status.settings.modelFallback;
  const fallbackSettings = status.ready && (status.settings.cpuRetry || status.settings.backendFallbacks?.length > 0);
  const showReady = !home || fallbackModel || fallbackSettings;
  const mismatch = status.ready && preference && preference.filename !== selectedModel;
  const error = mismatch ? "Choose the active model or reload your selection." : inventoryError || startError;
  function manageModels(panel) {
    if (!panel) return setActiveTab?.("models");
    if (window.confirm("Close this view and discard its temporary chat to manage models?")) {
      leaveReader(()=>setActiveTab("models"));
    }
  }

  async function askReader({source,question,previous,pages,signal,update}) {
    signal.throwIfAborted();
    if (submitting.current || switching.current || isBusy || !historySession) throw Error("Wait for the current chat to finish.");
    submitting.current=true;
    const cancel=()=>loadController.current?.abort();
    signal.addEventListener("abort",cancel);
    try {
      const ready=await ensureReady();
      signal.throwIfAborted();
      if (!ready) return;
      setIsBusy(true);
      const size=Number(ready.settings.contextSize)||4096;
      const maxTokens=Math.min(1024,Math.floor(size/4));
      const request=[{role:"user",content:question}];
      let budget=Math.min(18000,Math.floor((size-maxTokens-550)*2.5)-question.length);
      if (previous && budget>2600) {
        const prior=previous.question.slice(0,400), answer=previous.answer.slice(0,700);
        request.unshift({role:"user",content:prior},{role:"assistant",content:answer});
        budget-=prior.length+answer.length+100;
      }
      const article=source.type==="article";
      const {passages,note}=article ? {passages:[],note:"Selected article text only. Images and tables excluded."} : selectPages(pages,budget);
      const reader=article ? {kind:"article",library:source.library,path:source.articlePath,budget} : {url:source.url,passages};
      const model=ready.settings.model;
      const response=await streamChatWithLlm(request,{
        historySession,expectedModel:model,temperature:0.2,maxTokens,signal,
        reader,useWeb:false,autoSources:false
      },(_,text,_reason,reasoning)=>update(processMessageContent(text,reasoning).content));
      signal.throwIfAborted();
      const sources=response.webSources;
      if (article) {
        if (sources.length!==1 || sources[0].url!==source.url || !response.libraryContext)
          throw Error("Unable to verify the selected article. Refresh Library and retry.");
        passages.push({text:response.libraryContext});
      } else if (sources.length!==passages.length || sources.some((s,i)=>s.page!==passages[i].page || s.url!==source.url+"#page="+s.page))
        throw Error("Unable to verify the PDF sources. Restart the local server and retry.");
      const answer=processMessageContent(response.content,response.reasoningContent).content;
      if (!answer.trim()) throw Error("No answer returned. Try a shorter question.");
      return {question,answer,sources,model,note,passages,article,incomplete:response.finishReason==="length"};
    } finally {
      signal.removeEventListener("abort",cancel);
      submitting.current=false;
      setIsBusy(false);
    }
  }

  function openReaderChat(source,turns) {
    const id="chat_"+crypto.randomUUID();
    const transcript=turns.flatMap(turn=>[
      {role:"user",content:turn.question},
      {role:"assistant",content:turn.answer,webSources:turn.sources,
        libraryWarnings:[turn.note,turn.incomplete && "Answer cut short."].filter(Boolean)}
    ]);
    saveConversationState(id,transcript,turns.at(-1).model,source.title);
    leaveReader(()=>resume(id));
  }

    const picker = (panel=false) => <ChatModelPicker models={models} choice={recommendationChoice}
              readyLabel={readyLabel}
              advice={{ ...advice, candidate, pending: !status.ready && advice.pending }} preference={preference}
              onAutomatic={() => handleModelChange("automatic")} active={selectedModel} visible={panel || visible} lastUsed={previous?.filename} busy={isBusy}
              onSelect={handleModelChange} onOpen={() => refreshModels().catch(() => {})}
              onManage={()=>manageModels(panel)} />;
  const modelStatus = (panel=false) => <>
      <div className="chat-resume" role="status">
        {loadingModel ? <>
          <LoaderCircle size={14} className="progress-spinner" />
          Starting AI… {modelName(models.find(model => model.filename === loadingModel) || { filename: loadingModel })} {progress}
          <button type="button" className="btn" disabled={unloadPending} onClick={handleCancelLlmLoad}>Cancel</button>
        </> : error && (!status.ready || mismatch) ? <>
          <span>Unable to start AI. {error}</span>
          {!mismatch && !showFit && <button type="button" className="btn" onClick={inventoryError ? refreshModels : () => ensureReady()}>Retry</button>}
          <button type="button" className="btn" onClick={()=>manageModels(panel)}>Models</button>
        </> : status.ready ? (panel || showReady) && <>
          {readyLabel}
          {fallbackModel && " (fallback model)"}
          {fallbackSettings && " (fallback backend or settings)"}
        </> : cancelled && !manual ? "Startup cancelled. Your draft is safe." : showFit ? null : manual ? <>
          <span>Load a model before sending.</span>
          <button type="button" className="btn" onClick={() => ensureReady()}>Load</button>
        </> : home && !panel ? null : "AI will start automatically when you send a message."}
      </div>
      {showFit && <div className="chat-resume fit-advisory" role="group" aria-label="Model loading options">
        <span>{modelName(previous)} {savedFit.fit === "tight" ? "may leave little" : "may need more"} {savedFit.reason === "vram" ? "GPU memory" : "system memory"}{savedFit.fit === "unlikely" ? " than is available" : ""}.
          {manual ? " You can still load it with your current settings." : " Send to try your current settings."}
          {adjustment && <> Try <strong>{adjustment.label}</strong> for this load.</>}
        </span>
        {adjustment && <button type="button" className="btn"
          onClick={() => ensureReady({ adjustment: { filename: previous.filename, suggestion: savedFit.suggestion } })}>
          Apply suggested settings
        </button>}
        <button type="button" className="btn" onClick={() => handleModelChange("automatic")}>Use Automatic</button>
        <button type="button" className="btn" onClick={() => handleModelChange(previous.filename)}>Load manually</button>
      </div>}
  </>;
  const composer = (
    <div className="chat-composer">
      {modelStatus()}
      {attachments.length > 0 && (
        <div className="chat-attachments">
          {attachments.map((att) => (
            <div key={att.id} className="chat-attachment">
              {att.type === "image" ? (
                <img src={att.dataUrl} alt="" className="chat-attachment-thumb" />
              ) : (
                <FileText size={16} aria-hidden="true" style={{ flexShrink: 0 }} />
              )}
              <span className="chat-attachment-name" title={att.name}>{att.name}</span>
              <button
                type="button"
                className="chat-attachment-remove"
                disabled={isBusy} onClick={() => setAttachments(prev => prev.filter(item => item.id !== att.id))}
                aria-label={`Remove ${att.name}`}
              >
                <X size={14} />
              </button>
            </div>
          ))}
        </div>
      )}

      <div className="chat-composer-inner">
        {status.ready && !supportsVision && messages.some(messageContainsImage) && (
          <small role="status">This model sees only the text in earlier messages.</small>
        )}
        {showLibrary && (
          <LibraryPicker selected={libraryIds} onClose={() => setShowLibrary(false)}
            hybrid={hybridSearch} onHybrid={setHybridSearch}
            mode={useWebSearch ? "off" : sourceMode}
            onMode={mode => {
              setSourceMode(mode);
              setUseWebSearch(false);
              if (mode !== "manual") { setLibraryIds([]); setHybridSearch(false); }
            }}
            onQuestion={question => {
              setInput(draft => draft.trim() ? draft + "\n" + question : question);
              textareaRef.current?.focus();
            }}
            onChange={ids => {
              setLibraryIds(ids);
              if (!ids.some(id => id.startsWith("soma:"))) setHybridSearch(false);
              if (ids.length) setUseWebSearch(false);
            }} />
        )}
        <textarea
          ref={textareaRef}
          className="chat-composer-textarea"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              sendMessage();
            }
          }}
          placeholder={composerPlaceholder}
          aria-label="Message"
          disabled={isBusy}
          rows={1}
        />

        <div className="chat-composer-toolbar">
          <div className="chat-composer-toolbar-left chat-search-tools">
            <input type="file" ref={fileInputRef} style={{ display: "none" }} multiple onChange={handleFileChange} />
            <button
              type="button"
              className="chat-composer-icon-btn"
              onClick={() => fileInputRef.current?.click()}
              disabled={!status.ready || isBusy}
              aria-label="Attach files"
              title={status.ready ? "Attach files (text/code) or images (vision models only)" : "Load a model to attach files"}
            >
              <Plus size={20} />
            </button>
            <button type="button" className={`chat-composer-chip ${!useWebSearch && sourceMode !== "off" ? "active" : ""}`}
              aria-expanded={showLibrary} disabled={isBusy} onClick={() => setShowLibrary(value => !value)}
              title="Choose offline collections. Library search turns off Web.">
              <Library size={15} />
              <span>Sources · {useWebSearch || sourceMode === "off" ? "Off" : sourceMode === "automatic" ? "Auto" : libraryIds.length || "Choose"}{hybridSearch && " \u00b7 Hybrid"}</span>
              <ChevronDown size={13} />
            </button>
            <button
              type="button"
              className={`chat-composer-chip ${useWebSearch ? "active" : ""}`}
              onClick={() => {
                setShowLibrary(false);
                setLibraryIds([]);
                setHybridSearch(false);
                if (sourceMode === "manual") setSourceMode("off");
                setUseWebSearch(value => !value);
              }}
              disabled={offline || !status.ready || isBusy}
              aria-pressed={useWebSearch}
              title={offline ? "Web search unavailable while offline" : useWebSearch ? "Disable web search" : "Enable online search and clear library selection"}
            >
              <Globe2 size={15} />
              <span>{offline ? "Web offline" : "Web"}</span>
            </button>
            {status.ready && supportsThinking && (
              <button
                type="button"
                className={`chat-composer-chip ${deepThinkEnabled ? "active" : ""}`}
                disabled={isBusy || dictating}
                onClick={handleThinkingToggle}
                aria-pressed={deepThinkEnabled}
                title={deepThinkEnabled ? "Disable DeepThink reasoning" : "Enable DeepThink reasoning"}
              >
                <Brain size={15} />
                <span>Think</span>
              </button>
            )}
          </div>

          <div className="chat-composer-toolbar-right">
            {!dictating && picker()}
            {features.chatDictation && visible && (
              <ChatDictation key={home ? "home" : activeConversationId || newChat} disabled={isBusy}
                setActive={setDictating} setInput={setInput} textareaRef={textareaRef} showAlert={showAlert} />
            )}

            {isBusy && status.ready && !loadingModel ? (
              <button type="button" className="chat-composer-stop-btn" onClick={handleStopGeneration} aria-label="Stop generating" title="Stop generating">
                <Square size={14} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                className="chat-composer-send-btn"
                onClick={() => sendMessage()}
                disabled={!historySession || dictating || (!input.trim() && attachments.length === 0) || isBusy || !loading || (manual && !status.ready)}
                aria-label="Send message"
                title={home && !manual && !status.ready ? "AI will start automatically when you send a message." : "Send message"}
              >
                <ArrowUp size={18} strokeWidth={2.25} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <div className="text-chat-layout">
      {reading && <Reader key={reading.key} source={reading.source} close={closeReader}
        chat={{ask:askReader,open:openReaderChat,picker:picker(true),status:modelStatus(true),
          loading:!!loadingModel,busy:isBusy || dictating || !historySession,disabled:!loading || (manual && !status.ready)}}/>}
      {retry && <dialog ref={retryDialog} className="library-dialog retry-dialog" aria-label="Search Library and retry"
        onCancel={() => setRetry(null)}>
        <strong>Search Library and retry</strong>
        <p className="retry-question">{retry.question}</p>
        <p>Choose sources for this retry only. The original answer stays in the chat. Attachments from the question are excluded.</p>
        <LibraryPicker selected={retry.ids} hybrid={!!retry.hybrid}
          onHybrid={hybrid => setRetry({ ...retry, hybrid })}
          onChange={ids => setRetry({ ...retry, ids, hybrid: retry.hybrid && ids.some(id => id.startsWith("soma:")) })}
          onClose={() => setRetry(null)}
          onRetry={status.ready && !isBusy && historySession ? () => sendMessage(retry) : undefined} />
        {!status.ready && <p role="status">Load a model to retry.</p>}
      </dialog>}
      <section className="text-chat-main" aria-label={home ? "Home" : "Chat"}>
        {home ? (
          <Launcher suggest={isBusy || dictating ? null : question => {
              setInput(previous => previous.trim() ? previous + "\n" + question : question);
              textareaRef.current?.focus();
            }} composer={composer} search={search} setSearch={setSearch} draft={searchDraft} setDraft={setSearchDraft}
            openLibrary={openLibrary}
            recentSources={recentSources} clearReadingHistory={clearReadingHistory} rememberSource={rememberSource} dictating={dictating} />
        ) : !hasMessages ? (
          <div className="chat-home">
            <h1 className="chat-home-title">What can I help with?</h1>
            {composer}
            {homeSuggestions.length > 0 && !isBusy && !dictating && <ul className="chat-home-suggestions">
              {homeSuggestions.map(({ Icon, label, onClick }) => (
                <li key={label}>
                  <button type="button" className="chat-home-suggestion" onClick={onClick}>
                    <Icon size={18} aria-hidden="true" />
                    <span>{label}</span>
                  </button>
                </li>
              ))}
            </ul>}
          </div>
        ) : (
          <>
            <div className="chat-thread-bar">
              {!sidebarVisible && (
                <button type="button" className="chat-thread-btn chat-thread-sidebar-btn" onClick={onToggleSidebar} aria-label="Open sidebar" title="Open sidebar">
                  <PanelLeft size={18} />
                </button>
              )}
              {visible && <LibraryStatus openLibrary={openLibrary} />}
              <div
                className="chat-context"
                title={`Context used: ${contextUsed} / ${contextMax} tokens`}
                aria-label={`Context used: ${contextPercent}%`}
              >
                <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
                  <circle cx="10" cy="10" r="8" stroke="var(--border-color)" strokeWidth="2.5" fill="none" />
                  <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="2.5" fill="none"
                    strokeDasharray={2 * Math.PI * 8}
                    strokeDashoffset={2 * Math.PI * 8 * (1 - contextPercent / 100)}
                    strokeLinecap="round" transform="rotate(-90 10 10)"
                  />
                </svg>
                <span>{contextPercent}%</span>
              </div>
              <button type="button" className="chat-thread-btn" disabled={isBusy} onClick={handleClearChat} aria-label="Clear this chat" title="Clear this chat">
                <Trash2 size={16} />
              </button>
            </div>

            <div
              ref={chatMessagesRef}
              className="chat-messages"
              onScroll={handleMessagesScroll}
            >
              <div className="chat-thread">
                {messages.map((message, index) => {
                  const origin = answerSource(message);
                  const question = origin?.retry && retryQuestion(messages[index - 1]);
                  const processed = processMessageContent(
                    Array.isArray(message.content) ? "" : (message.content || ""),
                    message.reasoning || ""
                  );
                  const displayContent = Array.isArray(message.content) ? message.content : processed.content;
                  const displayReasoning = processed.reasoning;
                  const hasDisplayContent = Array.isArray(displayContent)
                    ? displayContent.length > 0
                    : Boolean(String(displayContent || "").trim());

                  return (
                    <div
                      key={`${message.role}-${index}`}
                      className={`chat-message-row ${message.role === "user" ? "user" : "ai"}`}
                    >
                      <span className="sr-only">{message.role === "user" ? "You said:" : "Assistant said:"}</span>
                      <div className="chat-bubble-wrap">
                        {message.role === "assistant" && displayReasoning && (
                          <ChatThinkingSection
                            reasoning={displayReasoning}
                            timeElapsed={Number(message.thinkingDuration) || 0}
                            isComplete={!message.generationStats || message.generationStats.status === "complete"}
                          />
                        )}
                        {origin && <EvidenceStatus origin={origin}
                          disabled={isBusy || dictating || !historySession}
                          onRetry={question ? () => setRetry({ question, index, answer: message, ids: [...libraryIds] }) : undefined} />}
                        {(hasDisplayContent || message.error) && (
                          <div className={`chat-bubble ${message.error ? "error" : ""}`}>
                            {Array.isArray(displayContent) ? (
                              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                                {displayContent.map((item, idx) => {
                                  if (item.type === "text") return <MarkdownRenderer key={idx} content={item.text} />;
                                  if (item.type === "image_url") return (
                                    <img key={idx} src={item.image_url.url} alt="Attached image"
                                      style={{ maxWidth: "240px", maxHeight: "180px", objectFit: "contain", borderRadius: "8px", marginTop: "4px" }}
                                    />
                                  );
                                  return null;
                                })}
                              </div>
                            ) : (
                              <MarkdownRenderer content={displayContent} sources={message.webSources} />
                            )}
                          </div>
                        )}
                        {message.role === "assistant" && Array.isArray(message.webSources) && message.webSources.length > 0 && (
                          <div className="chat-sources">
                            <div className="chat-sources-title">
                              {["kiwix", "soma", "personal"].includes(message.webSources[0]?.provider) ? <Library size={13} /> : <Globe2 size={13} />}
                              <span>Sources</span>
                            </div>
                            {message.webSources.map((source, sourceIndex) => (
                              <a key={`${source.url}-${sourceIndex}`} href={source.url} target="_blank" rel="noreferrer">
                                [{source.index || sourceIndex + 1}] {referenceLabel(source) && <strong>{referenceLabel(source)} &middot; </strong>}
                                {source.title || source.url}
                                {referenceDate(source) && <span> &middot; {referenceDate(source)}</span>}
                              </a>
                            ))}
                            {evidence.current.has(message.webSources) && (
                              <details className="chat-evidence">
                                <summary>Passages sent to the model</summary>
                                <p>Compare each claim with its numbered passage. A citation alone cannot confirm accuracy.</p>
                                <div>{evidence.current.get(message.webSources)}</div>
                              </details>
                            )}
                          </div>
                        )}

                        {message.role === "assistant" && message.generationStats && !message.error && (
                          <>
                            {message.generationStats.truncated && (
                              <div className="chat-generation-warning">
                                Response reached the token limit. Ask "continue" or switch Max Response Tokens to Manual for a larger cap.
                              </div>
                            )}
                            <div className={`chat-generation-stats ${message.generationStats.status}`}>
                              {message.generationStats.status === "starting" ? (
                                <><LoaderCircle size={12} className="progress-spinner" /> {message.generationStats.automatic ? "Checking sources…" : message.generationStats.library ? "Searching the library…" : message.generationStats.web ? "Searching the web…" : message.generationStats.vision ? "Reading the image…" : "Thinking…"}</>
                              ) : message.generationStats.status === "streaming" ? (
                                <><Zap size={12} aria-hidden="true" /> {message.generationStats.tokensPerSecond.toFixed(1)} tok/s</>
                              ) : (
                                <>{message.generationStats.tokens} tokens · {formatGenerationTime(message.generationStats.seconds)}</>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div ref={bottomRef} />
            </div>

            <div className="chat-composer-dock">{composer}</div>
          </>
        )}
      </section>
    </div>
  );
}
// PDF text is extracted in the browser, so PDFs work with every model, not only vision ones.
// pdf.js is loaded on first use to keep it out of the main bundle.
async function extractPdfText(file) {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
  const pages = [];
  for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
    const page = await pdf.getPage(pageNumber);
    const textContent = await page.getTextContent();
    const text = textContent.items.map((item) => (item.str || "") + (item.hasEOL ? "\n" : " ")).join("").trim();
    if (text) pages.push(`[Page ${pageNumber}]\n${text}`);
  }
  await pdf.destroy();
  return pages.join("\n\n");
}

function MathFormula({ tex, display = false }) {
  const html = katex.renderToString(tex, { displayMode: display, throwOnError: false, output: "html" });
  return display
    ? <div className="chat-math-block" dangerouslySetInnerHTML={{ __html: html }} />
    : <span dangerouslySetInnerHTML={{ __html: html }} />;
}

// Inline math: \( ... \) or $...$ (no space just inside the dollars and no digit right
// after the closing one, so prices like "$5 and $10" stay plain text).
const INLINE_MATH = String.raw`\\\(.+?\\\)|\$(?:[^\s$]|[^\s$][^$\n]*?[^\s$])\$(?!\d)`;

function renderInline(text, sources) {
  const regex = new RegExp(`(${INLINE_MATH}|\\*\\*.*?\\*\\*|\`.*?\`|\\*.*?\\*|\\[.*?\\]\\(.*?\\))`, "g");
  const parts = text.split(regex);

  return parts.map((part, idx) => {
    if (part.length > 4 && part.startsWith("\\(") && part.endsWith("\\)")) {
      return <MathFormula key={idx} tex={part.slice(2, -2)} />;
    }
    if (part.length > 2 && part.startsWith("$") && part.endsWith("$")) {
      return <MathFormula key={idx} tex={part.slice(1, -1)} />;
    }
    if (part.startsWith("**") && part.endsWith("**")) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`")) {
      return <code key={idx} className="markdown-inline-code">{part.slice(1, -1)}</code>;
    }
    if (part.startsWith("*") && part.endsWith("*")) {
      return <em key={idx}>{part.slice(1, -1)}</em>;
    }
    if (part.startsWith("[") && part.includes("](") && part.endsWith(")")) {
      const match = part.match(/\[(.*?)\]\((.*?)\)/);
      if (match) {
        return (
          <a key={idx} href={match[2]} target="_blank" rel="noopener noreferrer" className="markdown-link">
            {match[1]}
          </a>
        );
      }
    }
    if (!sources?.length) return part;
    const inline = sources.some(s => ["kiwix", "soma", "personal"].includes(s.provider)) ? expandCitations(part) : part;
    return inline.split(/(\[\d+\])/g).map((token, i) => {
      const source = i % 2 && sources.find(s => s.index === Number(token.slice(1, -1)));
      if (!source || !["kiwix", "soma", "personal"].includes(source.provider)) return token;
      return <a key={i} className="markdown-link" href={source.url} title={source.title}
        target="_blank" rel="noreferrer">{token}</a>;
    });
  });
}

export function MarkdownRenderer({ content, sources }) {
  const parseInlineMarkdown = text => renderInline(text, sources);
  if (typeof content !== 'string') return null;

  const parts = content.split(/(```[\s\S]*?```|\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\])/g);
  const isTableSeparator = (line) => /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(line.trim());
  const splitTableRow = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());

  return (
    <div className="markdown-body">
      {parts.map((part, index) => {
        if (part.length > 4 && part.startsWith("$$") && part.endsWith("$$")) {
          return <MathFormula key={index} tex={part.slice(2, -2).trim()} display />;
        }
        if (part.length > 4 && part.startsWith("\\[") && part.endsWith("\\]")) {
          return <MathFormula key={index} tex={part.slice(2, -2).trim()} display />;
        }
        if (part.startsWith("```") && part.endsWith("```")) {
          const match = part.match(/```(\w*)\n([\s\S]*?)```/);
          const lang = match ? match[1] : "";
          const code = match ? match[2] : part.slice(3, -3);
          return (
            <pre key={index} className="markdown-code-block">
              {lang && <div className="markdown-code-lang">{lang}</div>}
              <code>{code.trim()}</code>
            </pre>
          );
        } else {
          const rawLines = part.split(/\r?\n/);
          const blocks = [];
          let currentBlock = null;

          for (let i = 0; i < rawLines.length; i++) {
            const line = rawLines[i];
            const trimmed = line.trim();

            if (trimmed.startsWith("|") && i + 1 < rawLines.length && isTableSeparator(rawLines[i + 1])) {
              if (currentBlock) { blocks.push(currentBlock); currentBlock = null; }
              const header = splitTableRow(line);
              const rows = [];
              i += 2;
              while (i < rawLines.length && rawLines[i].trim().startsWith("|")) {
                rows.push(splitTableRow(rawLines[i]));
                i += 1;
              }
              i -= 1;
              blocks.push({ type: "table", header, rows });
            } else if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
              if (currentBlock) { blocks.push(currentBlock); currentBlock = null; }
              blocks.push({ type: "hr" });
            } else if (trimmed.startsWith(">")) {
              const quoteLine = trimmed.replace(/^>\s?/, "");
              if (currentBlock && currentBlock.type === "quote") {
                currentBlock.lines.push(quoteLine);
              } else {
                if (currentBlock) { blocks.push(currentBlock); }
                currentBlock = { type: "quote", lines: [quoteLine] };
              }
            } else if (trimmed.startsWith("### ")) {
              if (currentBlock) { blocks.push(currentBlock); currentBlock = null; }
              blocks.push({ type: "h4", content: trimmed.slice(4) });
            } else if (trimmed.startsWith("## ")) {
              if (currentBlock) { blocks.push(currentBlock); currentBlock = null; }
              blocks.push({ type: "h3", content: trimmed.slice(3) });
            } else if (trimmed.startsWith("# ")) {
              if (currentBlock) { blocks.push(currentBlock); currentBlock = null; }
              blocks.push({ type: "h2", content: trimmed.slice(2) });
            } else if (trimmed.startsWith("* ") || trimmed.startsWith("- ")) {
              const itemContent = trimmed.slice(2);
              if (currentBlock && currentBlock.type === "ul") {
                currentBlock.items.push(itemContent);
              } else {
                if (currentBlock) { blocks.push(currentBlock); }
                currentBlock = { type: "ul", items: [itemContent] };
              }
            } else {
              const numMatch = trimmed.match(/^(\d+)\.\s+(.*)/);
              if (numMatch) {
                const itemContent = numMatch[2];
                if (currentBlock && currentBlock.type === "ol") {
                  currentBlock.items.push(itemContent);
                } else {
                  if (currentBlock) { blocks.push(currentBlock); }
                  currentBlock = { type: "ol", items: [itemContent] };
                }
              } else if (trimmed === "") {
                if (currentBlock) { blocks.push(currentBlock); currentBlock = null; }
              } else {
                if (currentBlock && currentBlock.type === "p") {
                  currentBlock.lines.push(line);
                } else {
                  if (currentBlock) { blocks.push(currentBlock); }
                  currentBlock = { type: "p", lines: [line] };
                }
              }
            }
          }
          if (currentBlock) {
            blocks.push(currentBlock);
          }

          return blocks.map((block, blockIdx) => {
            switch (block.type) {
              case "h4":
                return <h4 key={blockIdx}>{parseInlineMarkdown(block.content)}</h4>;
              case "h3":
                return <h3 key={blockIdx}>{parseInlineMarkdown(block.content)}</h3>;
              case "h2":
                return <h2 key={blockIdx}>{parseInlineMarkdown(block.content)}</h2>;
              case "ul":
                return (
                  <ul key={blockIdx}>
                    {block.items.map((item, itemIdx) => (
                      <li key={itemIdx}>{parseInlineMarkdown(item)}</li>
                    ))}
                  </ul>
                );
              case "ol":
                return (
                  <ol key={blockIdx}>
                    {block.items.map((item, itemIdx) => (
                      <li key={itemIdx}>{parseInlineMarkdown(item)}</li>
                    ))}
                  </ol>
                );
              case "table":
                return (
                  <div key={blockIdx} className="chat-table-wrap">
                    <table className="chat-table">
                      <thead>
                        <tr>{block.header.map((cell, cellIdx) => <th key={cellIdx}>{parseInlineMarkdown(cell)}</th>)}</tr>
                      </thead>
                      <tbody>
                        {block.rows.map((row, rowIdx) => (
                          <tr key={rowIdx}>
                            {block.header.map((_, cellIdx) => <td key={cellIdx}>{parseInlineMarkdown(row[cellIdx] || "")}</td>)}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                );
              case "hr":
                return <hr key={blockIdx} />;
              case "quote":
                return <blockquote key={blockIdx}>{parseInlineMarkdown(block.lines.join(" "))}</blockquote>;
              case "p": {
                // A lone bold line such as "🧠 **Analysis:**" acts as a section label, so it gets heading spacing
                const isSectionLabel = block.lines.length === 1 && /^[^\w*]*\*\*[^*]+\*\*:?$/u.test(block.lines[0].trim());
                // Keep the model's single line breaks (addresses, emails, poems)
                return (
                  <p key={blockIdx} className={isSectionLabel ? "md-section-label" : undefined}>
                    {block.lines.map((line, lineIdx) => (
                      <React.Fragment key={lineIdx}>
                        {lineIdx > 0 && <br />}
                        {parseInlineMarkdown(line.trim())}
                      </React.Fragment>
                    ))}
                  </p>
                );
              }
              default:
                return null;
            }
          });
        }
      })}
    </div>
  );
}

export default TextChat;
