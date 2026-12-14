import { useEffect, useRef, useState } from "react";
import { Mic, Square, X, LoaderCircle } from "lucide-react";
import { getSpeechStatus, listSpeechModels, transcribeSpeech } from "../services/api";
import { createMicRecorder } from "../utils/audio";
import { appendDictation, chooseSpeechModel, hasSound } from "../utils/dictation";

// Each recording owns its permission request, recorder and transcription.
// A late result must never be inserted into the next conversation.
export default function ChatDictation({ disabled, setInput, textareaRef, showAlert, setActive }) {
  const session = useRef(null);
  const [phase, setPhase] = useState("idle");
  const [elapsed, setElapsed] = useState(0);

  function cancel() {
    const current = session.current;
    if (!current) return;
    session.current = null;
    current.abort.abort();
    current.recorder?.cancel().catch(() => {});
    setPhase("idle");
    setActive(false);
  }

  useEffect(() => {
    const onHidden = () => { if (document.hidden) cancel(); };
    const onKey = event => { if (event.key === "Escape") cancel(); };
    document.addEventListener("visibilitychange", onHidden);
    document.addEventListener("keydown", onKey);
    window.addEventListener("pagehide", cancel);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("pagehide", cancel);
      cancel();
    };
  }, []);

  useEffect(() => {
    if (phase !== "recording") return;
    const start = Date.now();
    const timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - start) / 1000);
      setElapsed(seconds);
      if (seconds >= 120) finish();
    }, 500);
    return () => clearInterval(timer);
  }, [phase]);

  async function start() {
    if (disabled || session.current) return;
    const current = { abort: new AbortController() };
    session.current = current;
    setActive(true);
    setPhase("starting");
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw Error("Use the local Pepper address in a browser with microphone access.");
      const [status, models] = await Promise.all([getSpeechStatus(), listSpeechModels()]);
      if (session.current !== current) return;
      if (!status.backends?.some(b => b.key === "cpu" && b.installed)) throw Error("The Whisper CPU engine is missing from this Pepper installation.");
      current.model = chooseSpeechModel(models);
      if (!current.model) throw Error("No local dictation model found. Restore ggml-base.en.bin in Pepper’s Models/Speech folder.");
      const recorder = await createMicRecorder(current.abort.signal);
      if (session.current !== current) return recorder.cancel().catch(() => {});
      current.recorder = recorder;
      setElapsed(0);
      setPhase("recording");
    } catch (error) {
      if (session.current !== current) return;
      cancel();
      const message = error.name === "NotAllowedError" ? "Allow microphone access for this site in your browser and Windows settings."
        : error.name === "NotFoundError" ? "Connect a microphone. In Remote Desktop, enable audio recording from this computer before connecting."
        : error.message;
      showAlert({ title: "Dictation unavailable", message });
    }
  }

  async function finish() {
    const current = session.current;
    if (!current?.recorder) return;
    const recorder = current.recorder;
    current.recorder = null;
    setPhase("transcribing");
    try {
      const audio = await recorder.stop();
      if (!await hasSound(audio)) throw Error("No speech detected. Check your microphone and try again.");
      if (session.current !== current) return;
      const result = await transcribeSpeech(audio, {
        model: current.model.filename, backendPreference: "cpu", save: false,
        language: current.model.language === "English" ? "en" : "auto",
        filename: "dictation.wav", signal: current.abort.signal,
      });
      if (session.current !== current) return;
      const text = String(result?.text || "").trim();
      if (!text || /^\[BLANK_AUDIO\]$/i.test(text)) throw Error("No speech detected. Please try again.");
      setInput(draft => appendDictation(draft, text));
      textareaRef.current?.focus();
    } catch (error) {
      if (session.current === current) showAlert({ title: "Could not transcribe", message: error.message });
    } finally {
      if (session.current === current) cancel();
    }
  }

  if (phase === "idle") return (
    <button type="button" className="chat-composer-icon-btn" aria-label="Dictate message"
      title="Dictate locally and review before sending" disabled={disabled} onClick={start}>
      <Mic size={18} />
    </button>
  );

  return (
    <div className="chat-dictation">
      {phase === "recording" ? (
        <button type="button" className="chat-composer-chip" onClick={finish} aria-label="Finish dictation" title="Stop recording and add the words to your draft">
          <Square size={12} fill="currentColor" />
          <span>Done · {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}</span>
        </button>
      ) : (
        <span role="status"><LoaderCircle size={15} className="progress-spinner" />
          {phase === "starting" ? "Starting mic…" : "Transcribing…"}</span>
      )}
      <button type="button" className="chat-composer-icon-btn" title="Cancel dictation" aria-label="Cancel dictation" onClick={cancel}>
        <X size={17} />
      </button>
    </div>
  );
}
