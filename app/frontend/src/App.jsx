import { enabledScreen, features } from "./features";
import { useState, useEffect, useRef, useCallback, useMemo, useSyncExternalStore } from "react";
import { browserPreferences, createChatStore, defaultPrompt } from "./services/chatHistory";
import { brand } from "./branding";
import LibraryBrowser from "./components/LibraryBrowser";
import { canAskPdf } from "./services/readerChat";
import "./styles/launcher.css";
import Sidebar from "./components/Sidebar";
import TopStatusBar from "./components/TopStatusBar";
import Generator from "./components/Generator";
import ModelManager from "./components/ModelManager";
import Settings from "./components/Settings";
import TextChat from "./components/TextChat";
import SpeechTranscriber from "./components/SpeechTranscriber";
import TextToSpeech from "./components/TextToSpeech";
import { cleanupCandidates, formatBytes, getCleanupCandidates, getDiagnostics, getHardwareSpecs, getHealth, getTelemetry, getBackendOptions, getBackendStatus, listGeneratedOutputs, updateHistory, listSpeechTranscriptions, deleteSpeechTranscription, listTtsOutputs, deleteTtsOutput } from "./services/api";
import "./App.css";

// Screens live in the URL hash (#/chat, #/chat/<id>, #/images, ...) so a refresh
// reopens the same screen and the browser's back/forward buttons work.
const ROUTE_TO_TAB = Object.fromEntries(Object.entries({
  home: "home",
  library: "library",
  chat: "chat",
  images: "generator",
  transcribe: "speech",
  voice: "tts",
  models: "models",
  settings: "settings",
}).filter(([, tab]) => enabledScreen(tab)));
const TAB_TO_ROUTE = Object.fromEntries(Object.entries(ROUTE_TO_TAB).map(([route, tab]) => [tab, route]));

function readRoute() {
  const [route, id] = window.location.hash.replace(/^#\/?/, "").split("/");
  const tab = ROUTE_TO_TAB[route] || "home";
  const conversationId = route === "chat" && id ? decodeURIComponent(id) : null;
  return { tab, conversationId };
}

function routeHash(tab, conversationId) {
  const route = TAB_TO_ROUTE[tab] || "chat";
  return tab === "chat" && conversationId ? `#/${route}/${encodeURIComponent(conversationId)}` : `#/${route}`;
}

function App() {
  const dialogResolverRef = useRef(null);
  const [dialog, setDialog] = useState(null);

  const closeDialog = useCallback((value) => {
    const resolver = dialogResolverRef.current;
    dialogResolverRef.current = null;
    setDialog(null);
    if (resolver) resolver(value);
  }, []);

  const showConfirm = useCallback(({ title = "Confirm Action", message, confirmLabel = "OK", cancelLabel = "Cancel", danger = false }) => {
    return new Promise((resolve) => {
      dialogResolverRef.current = resolve;
      setDialog({ type: "confirm", title, message, confirmLabel, cancelLabel, danger });
    });
  }, []);

  const showAlert = useCallback(({ title = "Notice", message, confirmLabel = "OK", danger = false }) => {
    return new Promise((resolve) => {
      dialogResolverRef.current = resolve;
      setDialog({ type: "alert", title, message, confirmLabel, danger });
    });
  }, []);

  // Theme State
  const [theme, setTheme] = useState(() => {
    const saved = localStorage.getItem("theme");
    if (saved) return saved;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem("theme", theme);
  }, [theme]);

  // Navigation
  const [activeTab, setActiveTab] = useState(() => readRoute().tab);

  const [newChat, setNewChat] = useState(0);
  const [lookup, setLookup] = useState(null);
  const [recentSources, setRecentSources] = useState([]);
  const [reading, setReading] = useState(null);
  const afterReader = useRef(null);
  function leaveReader(action) {
    afterReader.current = action;
    closeReader();
  }
  useEffect(()=>{
    if (reading || !afterReader.current) return;
    const action = afterReader.current;
    afterReader.current = null;
    action();
  },[reading]);
  useEffect(() => {
    if (!reading) return;
    const back = event => {
      setReading(null);
      // Leave the still-mounted Library's view and scroll position intact.
      if (location.hash === reading.route) event.stopImmediatePropagation();
    };
    window.addEventListener("popstate", back, true);
    return () => window.removeEventListener("popstate", back, true);
  }, [reading]);
  function closeReader() {
    if (window.history.state?.reader === reading.key) window.history.back();
    else setReading(null);
  }
  const [readingHistory, setReadingHistory] = useState(false);
  const [libraryQuestion, setLibraryQuestion] = useState(null);
  const historyControls = {
    enabled: readingHistory,
    clear: () => setRecentSources([]),
    change(enabled) {
      setReadingHistory(enabled);
      if (!enabled) setRecentSources([]);
    },
  };
  useEffect(() => {
    const remove = event => setRecentSources(prev => prev.filter(row => row.url !== event.detail));
    window.addEventListener("personal-removed", remove);
    return () => window.removeEventListener("personal-removed", remove);
  }, []);
  const openLibrary = (query, scope) => {
    if (query !== undefined) setLookup({ query, scope });
    setActiveTab("library");
  };
  const rememberSource = (source, read = false) => {
    if (read) {
      const key = crypto.randomUUID();
      window.history.pushState({reader:key}, "");
      setReading({key,source,route:location.hash});
    }
    if (!readingHistory) return;
    const { url, title, detail, provider, referenceStatus, type } = source;
    const item = { url, title, detail, provider, referenceStatus, type, aiAllowed:canAskPdf(source), timestamp: Date.now() };
    setRecentSources(prev => [item, ...prev.filter(row => row.url !== item.url)].slice(0, 5));
  };
  useEffect(() => { document.title = brand.title; }, []);

  // Prompts
  const [prompt, setPrompt] = useState("");
  const [negativePrompt, setNegativePrompt] = useState("");

  // Model & Server Status
  const [activeModel, setActiveModel] = useState(null);
  const [serverRunning, setServerRunning] = useState(false);
  const [isLlmLoaded, setIsLlmLoaded] = useState(false);
  const [backendOptions, setBackendOptions] = useState({
    options: [{ id: "cpu", label: "CPU", available: true }],
    cudaAvailable: false,
    vulkanAvailable: false,
    defaultBackendType: "cpu",
  });
  const [health, setHealth] = useState(null);
  const [cleanupItems, setCleanupItems] = useState([]);
  const [isReadinessBusy, setIsReadinessBusy] = useState(false);
  const [diagnosticsCopied, setDiagnosticsCopied] = useState(false);

  // Gallery History
  const [generatedImages, setGeneratedImages] = useState([]);

  // Generation status
  const [isGenerating, setIsGenerating] = useState(false);
  const [generationProgress, setGenerationProgress] = useState(0);

  // System Specifications & Telemetry
  const [specs, setSpecs] = useState({
    os_name: "Loading Specs...",
    cpu_name: "Loading Specs...",
    cpu_cores_physical: 4,
    cpu_cores_logical: 8,
    ram_total_gb: 0,
    gpu_name: "Loading Specs...",
  });

  const [telemetry, setTelemetry] = useState({
    cpu_usage: 0,
    ram_used_gb: 0,
    ram_total_gb: 0,
    gpu_name: "Detecting...",
    vram_used_gb: 0,
    vram_total_gb: 0,
  });

  // Default Image Constraints
  const [constraints, setConstraints] = useState({
    width: 1024,
    height: 1024,
    steps: 4,          // Recommended default steps for Flux.1 Schnell/Lightning
    npuSteps: 4,
    standardSteps: 20,
    cfgScale: 1.0,     // Recommended default CFG for Flux.1 Schnell
    sampler: "euler_a",
    seed: -1,
    denoisingStrength: 0.7,
    useGpu: true,
    useTaesd: true,
    useFlashAttn: true,
    useTiling: false,
    vaeTiling: true,
    vaeOnCpu: false,
    threads: 4,
    backendType: "auto",
  });

  const recommendationChoice = useState("balanced");
  const [textSettings, setTextSettings] = useState(() => {
    const saved = localStorage.getItem("pepper.textPreferences");
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        return {
          ...parsed,
          systemPrompt: defaultPrompt,
          enableThinking: parsed.enableThinking === true,
          maxTokens: !parsed.maxTokens || parsed.maxTokens === 384 ? 1024 : parsed.maxTokens,
          responseTokenMode: parsed.responseTokenMode || "auto",
        };
      } catch (_) {}
    }
    return {
      contextSize: 0,
      temperature: 0.7,
      systemPrompt: defaultPrompt,
      threads: Math.max(4, Math.min(16, (navigator.hardwareConcurrency || 4) - 2)),
      enableThinking: false,
      // New performance settings
      gpuLayers: -1,
      maxTokens: 1024,
      responseTokenMode: "auto",
      topP: 0.95,
      topK: 40,
      minP: 0.05,
      repeatPenalty: 1.1,
      seed: null,
      performanceProfile: "balanced",
      flashAttn: true,
      cacheTypeK: "q8_0",
      cacheTypeV: "q8_0",
      mlock: false,
      mmap: true,
      cachePrompt: true,
      defragThold: 0.1,
      batchSize: 512,
      ubatchSize: 512,
      preferredBackend: "auto",
    };
  });

  useEffect(() => {
    localStorage.setItem("pepper.textPreferences", JSON.stringify(browserPreferences(textSettings)));
  }, [textSettings]);

  const [speechSettings, setSpeechSettings] = useState(() => {
    const saved = localStorage.getItem("speechSettings");
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        return {
          language: parsed.language || "auto",
          threads: Math.max(1, Math.min(32, Number(parsed.threads) || Math.max(1, Math.min(8, navigator.hardwareConcurrency || 4)))),
          backendPreference: ["auto", "vulkan", "metal", "cpu"].includes(parsed.backendPreference) ? parsed.backendPreference : "auto",
          translate: parsed.translate === true,
        };
      } catch (_) {}
    }
    return {
      language: "auto",
      threads: Math.max(1, Math.min(8, navigator.hardwareConcurrency || 4)),
      backendPreference: "auto",
      translate: false,
    };
  });

  useEffect(() => {
    if (features.standaloneTranscription) localStorage.setItem("speechSettings", JSON.stringify(speechSettings));
  }, [speechSettings]);

  const [ttsSettings, setTtsSettings] = useState(() => {
    const saved = localStorage.getItem("ttsSettings");
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        return {
          model: parsed.model || "",
          voice: parsed.voice || "af_heart",
          speed: Math.max(0.5, Math.min(2, Number(parsed.speed) || 1)),
        };
      } catch (_) {}
    }
    return {
      model: "",
      voice: "af_heart",
      speed: 1,
    };
  });

  useEffect(() => {
    if (features.standaloneSpeech) localStorage.setItem("ttsSettings", JSON.stringify(ttsSettings));
  }, [ttsSettings]);

  // Lifted Chat History States
  const [store] = useState(createChatStore);
  const history = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { conversations } = history;
  const generating = useRef(null);
  const [activeConversationId, setActiveConversationId] = useState(() => readRoute().conversationId);

  // Keep the URL in step with the screen; the first sync replaces the entry so the
  // initial load doesn't add an extra back-button step
  useEffect(() => {
    const hash = routeHash(activeTab, activeConversationId);
    if (window.location.hash === hash) return;
    if (!window.location.hash) {
      window.history.replaceState(null, "", hash);
    } else {
      window.location.hash = hash;
    }
  }, [activeTab, activeConversationId]);

  useEffect(() => {
    const handleHashChange = () => {
      const { tab, conversationId } = readRoute();
      setActiveTab(tab);
      if (tab === "chat") setActiveConversationId(conversationId);
    };
    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, []);
  const [sidebarVisible, setSidebarVisible] = useState(() => {
    const saved = localStorage.getItem("sidebarVisible");
    return saved !== "false";
  });

  useEffect(() => {
    localStorage.setItem("sidebarVisible", String(sidebarVisible));
  }, [sidebarVisible]);

  const [narrow, setNarrow] = useState(() => window.matchMedia("(max-width: 900px)").matches);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawer = useRef(null);
  useEffect(() => {
    const media = window.matchMedia("(max-width: 900px)");
    const resize = () => { setNarrow(media.matches); setDrawerOpen(false); };
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);
  useEffect(() => {
    if (drawerOpen) drawer.current?.showModal();
    else if (drawer.current?.open) {
      drawer.current.close();
      document.querySelector('.main-content [aria-label="Open sidebar"]')?.focus();
    }
  }, [drawerOpen]);
  useEffect(() => { setDrawerOpen(false); }, [activeTab, dialog]);

  const [fontSize, setFontSize] = useState(() => {
    const saved = localStorage.getItem("fontSize");
    return saved ? Number(saved) : 16;
  });

  useEffect(() => {
    document.documentElement.style.setProperty("--app-font-size", `${fontSize}px`);
    localStorage.setItem("fontSize", String(fontSize));
  }, [fontSize]);
  const [speechTranscriptions, setSpeechTranscriptions] = useState([]);
  const [selectedSpeechTranscript, setSelectedSpeechTranscript] = useState(null);
  const [ttsOutputs, setTtsOutputs] = useState([]);
  const [selectedTtsOutput, setSelectedTtsOutput] = useState(null);

  useEffect(() => {
    store.open();
  }, [store]);

  useEffect(() => {
    if (!history.session) return;
    setTextSettings(prev => ({ ...prev, systemPrompt: history.systemPrompt ?? defaultPrompt }));
  }, [history.session, history.systemPrompt]);

  useEffect(() => {
    if (!history.pending && !history.failures.length) return;
    const warn = event => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [history.pending, history.failures.length]);

  const applyTextSettings = async next => {
    if (next.systemPrompt !== textSettings.systemPrompt) {
      if (!history.session) throw new Error("Wait for chat history to load before changing the prompt.");
      await updateHistory("chat-prompt", { systemPrompt: next.systemPrompt, session: history.session });
    }
    setTextSettings(next);
  };

  const handleDeleteConversation = useCallback(async (id, e) => {
    e?.stopPropagation();
    if (generating.current === id) {
      return showAlert({ title: "Chat in use", message: "Stop the reply before deleting this chat." });
    }
    const result = await store.remove(id);
    if (result?.error) return showAlert({ title: "Could not delete chat", message: result.error });
    if (result === true) setActiveConversationId(current => current === id ? null : current);
  }, [store, showAlert]);

  const refreshSpeechTranscriptions = useCallback(async () => {
    try {
      const list = await listSpeechTranscriptions();
      setSpeechTranscriptions(list);
    } catch (err) {
      console.warn("Could not load speech transcriptions:", err);
      setSpeechTranscriptions([]);
    }
  }, []);

  const handleDeleteSpeechTranscription = useCallback(async (item, e) => {
    if (e) e.stopPropagation();
    const itemId = item.filename || item.metadata || item.textFile;
    if (!itemId) return;

    const ok = await showConfirm({
      title: "Delete Transcription",
      message: `Are you sure you want to delete "${item.displayName || item.sourceFilename || "this transcription"}"? This action cannot be undone.`,
      confirmLabel: "Delete",
      danger: true
    });
    if (!ok) return;

    try {
      await deleteSpeechTranscription(itemId);
      
      setSelectedSpeechTranscript((prev) => {
        if (prev) {
          const prevId = prev.filename || prev.metadata || prev.textFile;
          if (prevId === itemId) return null;
        }
        return prev;
      });

      refreshSpeechTranscriptions();
    } catch (err) {
      console.error("Failed to delete speech transcription:", err);
      showAlert({ title: "Delete Failed", message: err.message || String(err), danger: true });
    }
  }, [showConfirm, showAlert, setSelectedSpeechTranscript, refreshSpeechTranscriptions]);

  useEffect(() => {
    if (features.standaloneTranscription) refreshSpeechTranscriptions();
  }, [refreshSpeechTranscriptions]);

  const refreshTtsOutputs = useCallback(async () => {
    try {
      const list = await listTtsOutputs();
      setTtsOutputs(list);
    } catch (err) {
      console.warn("Could not load TTS outputs:", err);
      setTtsOutputs([]);
    }
  }, []);

  const handleDeleteTtsOutput = useCallback(async (item, e) => {
    if (e) e.stopPropagation();
    const itemId = item.filename || item.metadata;
    if (!itemId) return;

    const ok = await showConfirm({
      title: "Delete TTS Output",
      message: `Are you sure you want to delete "${item.displayName || item.audioFile || "this audio"}"? This action cannot be undone.`,
      confirmLabel: "Delete",
      danger: true
    });
    if (!ok) return;

    try {
      await deleteTtsOutput(itemId);
      setSelectedTtsOutput((prev) => {
        if (prev) {
          const prevId = prev.filename || prev.metadata;
          if (prevId === itemId) return null;
        }
        return prev;
      });
      refreshTtsOutputs();
    } catch (err) {
      console.error("Failed to delete TTS output:", err);
      showAlert({ title: "Delete Failed", message: err.message || String(err), danger: true });
    }
  }, [showConfirm, showAlert, refreshTtsOutputs]);

  useEffect(() => {
    if (features.standaloneSpeech) refreshTtsOutputs();
  }, [refreshTtsOutputs]);

  // Load hardware specifications on mount
  useEffect(() => {
    async function loadSpecs() {
      try {
        const hardware = await getHardwareSpecs();
        const backendInfo = features.imageGeneration ? await getBackendOptions() : {};
        setBackendOptions(backendInfo);
        setSpecs(hardware);
        // Default CPU threads count to match physical cores
        setConstraints((prev) => ({
          ...prev,
          threads: hardware.cpu_cores_physical || 4,
          backendType: prev.backendType === "auto" ? backendInfo.defaultBackendType || "cpu" : prev.backendType,
          useGpu: (prev.backendType === "auto" ? backendInfo.defaultBackendType : prev.backendType) !== "cpu",
        }));
        setTextSettings((prev) => ({
          ...prev,
          threads: prev.threads || hardware.cpu_cores_physical || 4
        }));
      } catch (err) {
        console.error("Error fetching hardware specs:", err);
      }
    }
    loadSpecs();
  }, []);

  const refreshReadiness = useCallback(async () => {
    setIsReadinessBusy(true);
    try {
      const [healthInfo, candidates] = await Promise.all([
        getHealth(),
        getCleanupCandidates().catch(() => []),
      ]);
      setHealth(healthInfo);
      setCleanupItems(candidates);
    } finally {
      setIsReadinessBusy(false);
    }
  }, []);

  useEffect(() => {
    refreshReadiness();
  }, [refreshReadiness]);

  const copyDiagnostics = useCallback(async () => {
    try {
      const diagnostics = await getDiagnostics();
      await navigator.clipboard.writeText(JSON.stringify(diagnostics, null, 2));
      setDiagnosticsCopied(true);
      setTimeout(() => setDiagnosticsCopied(false), 1800);
    } catch (err) {
      showAlert({ title: "Diagnostics Failed", message: err.message || String(err), danger: true });
    }
  }, [showAlert]);

  const cleanupSafeItems = useCallback(async () => {
    if (cleanupItems.length === 0) return;
    const totalBytes = cleanupItems.reduce((sum, item) => sum + Number(item.sizeBytes || 0), 0);
    const ok = await showConfirm({
      title: "Clean Safe Files?",
      message: `Delete ${cleanupItems.length} temporary/cache item${cleanupItems.length === 1 ? "" : "s"} and free about ${formatBytes(totalBytes)}?\n\nModels and generated outputs are not included.`,
      confirmLabel: "Clean",
      danger: true,
    });
    if (!ok) return;

    setIsReadinessBusy(true);
    try {
      await cleanupCandidates(cleanupItems.map((item) => item.id));
      await refreshReadiness();
    } catch (err) {
      showAlert({ title: "Cleanup Failed", message: err.message || String(err), danger: true });
    } finally {
      setIsReadinessBusy(false);
    }
  }, [cleanupItems, refreshReadiness, showAlert, showConfirm]);

  useEffect(() => {
    async function loadSavedOutputs() {
      const outputs = await listGeneratedOutputs();
      setGeneratedImages(outputs);
    }
    if (features.imageGeneration) loadSavedOutputs();
  }, []);

  // Save active model configuration to localStorage for persistence across reloads
  useEffect(() => {
    if (!features.imageGeneration) return;
    if (activeModel) {
      localStorage.setItem("active-model", activeModel);
    } else {
      localStorage.removeItem("active-model");
    }
  }, [activeModel]);

  // Check if server is already running on mount (handles page refresh and startup lag)
  useEffect(() => {
    if (!features.imageGeneration) return;
    let checkInterval = null;

    async function checkServerRunning() {
      const status = await getBackendStatus();
      const isRunning = Boolean(status.ready);
      if (isRunning) {
        if (checkInterval) clearInterval(checkInterval);

        const savedModel = localStorage.getItem("active-model");
        if (savedModel) {
          setActiveModel(savedModel);
          setServerRunning(true);
        } else {
          // Query the active model from status if possible, otherwise use fallback
          try {
            if (status && status.settings && status.settings.model) {
              const modelName = status.settings.model.split(/[\\/]/).pop();
              setActiveModel(modelName);
            }
          } catch (_) {}
          setServerRunning(true);
        }
      } else {
        // If server is not running, check if they had a simulated model active in browser mode
        const isTauriDesktop = typeof window !== "undefined" && window.__TAURI_INTERNALS__ !== undefined;
        if (!isTauriDesktop) {
          const savedModel = localStorage.getItem("active-model");
          if (savedModel) {
            setActiveModel(savedModel);
            setServerRunning(false);
          }
        }
      }
    }

    checkServerRunning();
    // Poll every 2 seconds to auto-detect when the backend becomes ready
    checkInterval = setInterval(checkServerRunning, 2000);

    return () => {
      if (checkInterval) clearInterval(checkInterval);
    };
  }, []);

  // Poll system telemetry usage statistics on interval
  useEffect(() => {
    async function updateTelemetry() {
      try {
        const stats = await getTelemetry();
        setTelemetry((prev) => (
          prev.cpu_usage === stats.cpu_usage &&
          prev.ram_used_gb === stats.ram_used_gb &&
          prev.ram_total_gb === stats.ram_total_gb &&
          prev.gpu_name === stats.gpu_name &&
          prev.vram_used_gb === stats.vram_used_gb &&
          prev.vram_total_gb === stats.vram_total_gb
            ? prev
            : stats
        ));
      } catch (err) {
        // Telemetry errors ignored
      }
    }

    updateTelemetry();
    const interval = setInterval(updateTelemetry, 1500); // Poll every 1.5 seconds

    return () => clearInterval(interval);
  }, []);

  // Sync active model settings default parameters
  useEffect(() => {
    if (activeModel) {
      const name = activeModel.toLowerCase();
      if (name.includes("lcm-dreamshaper-v7-fp16")) {
        setConstraints((prev) => ({
          ...prev,
          steps: 4,
          npuSteps: 4,
          cfgScale: 1.0,
          width: 512,
          height: 512,
          backendType: "openvino-npu",
          useGpu: true,
        }));
      } else if (name.includes("flux") || name.includes("schnell")) {
        setConstraints((prev) => ({
          ...prev,
          steps: 4,
          standardSteps: 4,
          cfgScale: 1.0,
          width: 1024,
          height: 1024,
        }));
      } else if (name.includes("lightning") || name.includes("turbo")) {
        setConstraints((prev) => ({
          ...prev,
          steps: 4,
          standardSteps: 4,
          cfgScale: 1.5,
          width: 1024,
          height: 1024,
        }));
      } else if (name.includes("sd15")) {
        setConstraints((prev) => ({
          ...prev,
          steps: 25,
          standardSteps: 25,
          cfgScale: 7.0,
          width: 512,
          height: 512,
        }));
      } else if (name.includes("sd35")) {
        setConstraints((prev) => ({
          ...prev,
          steps: 20,
          standardSteps: 20,
          cfgScale: 4.5,
          width: 1024,
          height: 1024,
        }));
      } else {
        // Fallback for custom or SD 1.x models (like CyberRealistic or arbitrary safetensors)
        setConstraints((prev) => ({
          ...prev,
          steps: 20,
          standardSteps: 20,
          cfgScale: 7.0,
          width: 512,
          height: 512,
        }));
      }
    }
  }, [activeModel]);

  // Tab contents are kept mounted to preserve loading/generation state when switching tabs

  const handleNewChat = useCallback(() => {
    setDrawerOpen(false);
    setNewChat(n => n + 1);
    setActiveConversationId(null);
    setActiveTab("chat");
  }, []);

  const toggleSidebar = useCallback(() => {
    if (narrow) setDrawerOpen(open => !open);
    else setSidebarVisible(visible => !visible);
  }, [narrow]);

  // Picking Images in the sidebar always lands on its start screen, even when it is already open
  const [imagesHomeSignal, setImagesHomeSignal] = useState(0);
  const openTabFromSidebar = useCallback((tab, id) => {
    setDrawerOpen(false);
    if (tab === "chat") {
      setActiveConversationId(current => id || current || conversations[0]?.id || null);
    }
    if (tab === "generator") setImagesHomeSignal((n) => n + 1);
    setActiveTab(tab);
  }, [conversations]);

  // The top bar only shows outside a running conversation, so chats get the full height
  const [chatInThread, setChatInThread] = useState(false);
  const showTopBar = !(activeTab === "chat" && chatInThread);

  const sidebarContent = useMemo(() => (
    <Sidebar
      collapsed={!narrow && !sidebarVisible}
      onToggleSidebar={toggleSidebar}
      activeTab={activeTab}
      setActiveTab={openTabFromSidebar}
      specs={specs}
      telemetry={telemetry}
      onNewChat={handleNewChat}
      conversations={conversations}
      activeConversationId={activeConversationId}
      onDeleteConversation={handleDeleteConversation}
      speechTranscriptions={speechTranscriptions}
      selectedSpeechTranscript={selectedSpeechTranscript}
      setSelectedSpeechTranscript={setSelectedSpeechTranscript}
      onDeleteSpeechTranscription={handleDeleteSpeechTranscription}
    />
  ), [narrow, sidebarVisible, toggleSidebar, activeTab, openTabFromSidebar, specs, telemetry, handleNewChat, conversations, activeConversationId, handleDeleteConversation, speechTranscriptions, selectedSpeechTranscript, handleDeleteSpeechTranscription]);

  // The status bar unloads models itself; keep the screens' view in step. The picked image
  // model stays selected so the next generate loads it again.
  const handleImageUnloaded = useCallback(() => setServerRunning(false), []);
  const handleTextUnloaded = useCallback(() => setIsLlmLoaded(false), []);

  return (
    <div className="app-container">
      {/* Sidebar with Navigation Rail & Specs */}
      {narrow ? <dialog className="navigation-drawer" ref={drawer} aria-label="Navigation"
        onCancel={event => { event.preventDefault(); setDrawerOpen(false); }}
        onClick={event => { if (event.target === event.currentTarget) setDrawerOpen(false); }}>
        {sidebarContent}
      </dialog> : sidebarContent}

      {/* Main Panel */}
      <div className="main-content">
        {(history.loadError || history.unreadable.length > 0 || history.interrupted > 0 || history.failures.length > 0) && (
          <div className="history-notice" role="alert">
            {history.loadError && <div>Chat history unavailable. {history.loadError}
              <button type="button" onClick={store.open}>Retry loading</button>
            </div>}
            {history.unreadable.length > 0 && <details>
              <summary>Couldn’t read {history.unreadable.length} saved {history.unreadable.length === 1 ? "file" : "files"}. Originals kept on disk.</summary>
              {history.unreadable.map(name => <div key={name}>{name}</div>)}
            </details>}
            {history.interrupted > 0 && <div>Interrupted save detected. Check the temporary files in Studio/app/chat-history.</div>}
            {history.failures.map(failure => (
              <div key={failure.id}>“{failure.title}” isn’t saved. Keep this tab open. {failure.message}
                <button type="button" onClick={() => store.retry(failure.id)}>Retry save</button>
              </div>
            ))}
          </div>
        )}
        {/* Top telemetry specs chips bar */}
        {showTopBar && (
        <TopStatusBar
          openLibrary={openLibrary}
          showAlert={showAlert}
          showModel={activeTab !== "home" && activeTab !== "chat"}
          onImageUnloaded={handleImageUnloaded}
          onTextUnloaded={handleTextUnloaded}
          theme={theme}
          setTheme={setTheme}
          sidebarVisible={!narrow && sidebarVisible}
          onToggleSidebar={toggleSidebar}
        />
        )}

        {/* Dynamic Workspace Container */}
        {enabledScreen("generator") && (
          <div style={{ display: activeTab === "generator" ? "flex" : "none", flex: 1, flexDirection: "column", overflow: "hidden" }}>
            <Generator
              homeSignal={imagesHomeSignal}
              prompt={prompt}
              setPrompt={setPrompt}
              negativePrompt={negativePrompt}
              setNegativePrompt={setNegativePrompt}
              constraints={constraints}
              setConstraints={setConstraints}
              activeModel={activeModel}
              generatedImages={generatedImages}
              setGeneratedImages={setGeneratedImages}
              isGenerating={isGenerating}
              setIsGenerating={setIsGenerating}
              generationProgress={generationProgress}
              setGenerationProgress={setGenerationProgress}
              setActiveTab={setActiveTab}
              setActiveModel={setActiveModel}
              showAlert={showAlert}
              showConfirm={showConfirm}
              specs={specs}
              textSettings={textSettings}
            />
          </div>
        )}

        <div style={{ display: activeTab === "models" ? "flex" : "none", flex: 1, flexDirection: "column", overflow: "hidden" }}>
          <ModelManager
            recommendationChoice={recommendationChoice}
            activeModel={activeModel}
            setActiveModel={setActiveModel}
            serverRunning={serverRunning}
            setServerRunning={setServerRunning}
            constraints={constraints}
            setConstraints={setConstraints}
            telemetry={telemetry}
            backendOptions={backendOptions}
            showAlert={showAlert}
            showConfirm={showConfirm}
            activeTab={activeTab}
            specs={specs}
            textSettings={textSettings}
          />
        </div>

        <LibraryBrowser visible={activeTab === "library"} lookup={lookup} onOpen={rememberSource}
          onRename={doc=>setRecentSources(rows=>rows.map(row=>row.url===doc.url ? {...row,title:doc.title} : row))}
          historyControls={historyControls} ask={question => {
            setLibraryQuestion(question);
            setActiveTab("home");
          }} />
        <div style={{ display: activeTab === "chat" || activeTab === "home" ? "flex" : "none", flex: 1, flexDirection: "column", overflow: "hidden" }}>
          <TextChat
            reading={reading} closeReader={closeReader} leaveReader={leaveReader}
            recommendationChoice={recommendationChoice}
            visible={activeTab === "chat" || activeTab === "home"}
            home={activeTab === "home"}
            newChat={newChat}
            openLibrary={openLibrary}
            recentSources={recentSources}
            libraryQuestion={libraryQuestion}
            clearReadingHistory={historyControls.clear}
            rememberSource={rememberSource}
            specs={specs}
            showAlert={showAlert}
            showConfirm={showConfirm}
            textSettings={textSettings}
            setTextSettings={setTextSettings}
            setActiveModel={setActiveModel}
            setServerRunning={setServerRunning}
            conversations={conversations}
            historySession={history.session}
            generating={generating}
            isRemoved={store.isRemoved}
            activeConversationId={activeConversationId}
            setActiveConversationId={setActiveConversationId}
            saveConversationState={store.save}
            setIsLlmLoaded={setIsLlmLoaded}
            setActiveTab={setActiveTab}
            onThreadChange={setChatInThread}
            sidebarVisible={!narrow && sidebarVisible}
            onToggleSidebar={toggleSidebar}
          />
        </div>

        {enabledScreen("speech") && (
          <div style={{ display: activeTab === "speech" ? "flex" : "none", flex: 1, flexDirection: "column", overflow: "hidden" }}>
            <SpeechTranscriber
              showAlert={showAlert}
              showConfirm={showConfirm}
              selectedTranscript={selectedSpeechTranscript}
              onTranscriptionsChanged={refreshSpeechTranscriptions}
              speechSettings={speechSettings}
              setSpeechSettings={setSpeechSettings}
            />
          </div>
        )}

        {enabledScreen("tts") && (
          <div style={{ display: activeTab === "tts" ? "flex" : "none", flex: 1, flexDirection: "column", overflow: "hidden" }}>
            <TextToSpeech
              showAlert={showAlert}
              showConfirm={showConfirm}
              selectedOutput={selectedTtsOutput}
              onOutputsChanged={refreshTtsOutputs}
              outputs={ttsOutputs}
              onDeleteOutput={handleDeleteTtsOutput}
              ttsSettings={ttsSettings}
              setTtsSettings={setTtsSettings}
            />
          </div>
        )}

        <div style={{ display: activeTab === "settings" ? "flex" : "none", flex: 1, flexDirection: "column", overflow: "hidden" }}>
          <Settings
            visible={activeTab === "settings"}
            constraints={constraints}
            setConstraints={setConstraints}
            activeModel={activeModel}
            specs={specs}
            backendOptions={backendOptions}
            setBackendOptions={setBackendOptions}
            serverRunning={serverRunning}
            setServerRunning={setServerRunning}
            setActiveModel={setActiveModel}
            showAlert={showAlert}
            showConfirm={showConfirm}
            textSettings={textSettings}
            setTextSettings={applyTextSettings}
            speechSettings={speechSettings}
            setSpeechSettings={setSpeechSettings}
            ttsSettings={ttsSettings}
            setTtsSettings={setTtsSettings}
            health={health}
            cleanupItems={cleanupItems}
            isReadinessBusy={isReadinessBusy}
            refreshReadiness={refreshReadiness}
            copyDiagnostics={copyDiagnostics}
            cleanupSafeItems={cleanupSafeItems}
            diagnosticsCopied={diagnosticsCopied}
            theme={theme}
            setTheme={setTheme}
            fontSize={fontSize}
            setFontSize={setFontSize}
          />
        </div>
      </div>

      {dialog && (
        <div className="app-dialog-backdrop" role="presentation">
          <div className="app-dialog" role="dialog" aria-modal="true" aria-labelledby="app-dialog-title">
            <h3 id="app-dialog-title" className="app-dialog-title">{dialog.title}</h3>
            <p className="app-dialog-message">{dialog.message}</p>
            <div className="app-dialog-actions">
              {dialog.type === "confirm" && (
                <button className="m3-btn m3-btn-outlined" onClick={() => closeDialog(false)}>
                  {dialog.cancelLabel}
                </button>
              )}
              <button
                className={`m3-btn ${dialog.danger ? "m3-btn-error" : "m3-btn-filled"}`}
                onClick={() => closeDialog(true)}
              >
                {dialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
