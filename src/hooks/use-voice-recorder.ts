"use client";

import { useRef, useState } from "react";
import { toast } from "sonner";

/** Minimal Web Speech typings (not in lib.dom for every TS target). */
type SpeechResultList = ArrayLike<{ 0: { transcript: string } }>;
type SpeechRec = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { results: SpeechResultList }) => void) | null;
  onerror: (() => void) | null;
  start: () => void;
  stop: () => void;
};

function speechCtor(): (new () => SpeechRec) | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as Record<string, unknown>;
  return (w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null) as (new () => SpeechRec) | null;
}

/**
 * Record from the mic and transcribe via `/api/transactions/transcribe` (Groq
 * Whisper), calling `onText` with the final transcript. While recording, the
 * browser's Web Speech API (where available) streams a live preview into `live`
 * so the user sees what they're saying; Whisper's result is the one used.
 */
export function useVoiceRecorder(onText: (text: string) => void) {
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [live, setLive] = useState("");
  const recorderRef = useRef<MediaRecorder | null>(null);
  const speechRef = useRef<SpeechRec | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  function startLivePreview() {
    const Ctor = speechCtor();
    if (!Ctor) return;
    try {
      const rec = new Ctor();
      rec.lang = navigator.language || "en-US";
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (e) =>
        setLive(Array.from(e.results, (r) => r[0].transcript).join(" ").trim());
      rec.onerror = () => {}; // preview is best-effort; Whisper still runs
      rec.start();
      speechRef.current = rec;
    } catch {
      speechRef.current = null;
    }
  }

  function stopLivePreview() {
    try {
      speechRef.current?.stop();
    } catch {
      // already stopped
    }
    speechRef.current = null;
  }

  async function start() {
    if (!navigator.mediaDevices?.getUserMedia) {
      toast.error("This browser can't record audio. Type your message instead.");
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      toast.error("Microphone blocked", { description: "Allow mic access for this site, then try again." });
      return;
    }
    chunksRef.current = [];
    setLive("");
    const recorder = new MediaRecorder(stream);
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunksRef.current.push(e.data);
    };
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      void upload(recorder.mimeType || "audio/webm");
    };
    recorderRef.current = recorder;
    recorder.start();
    startLivePreview();
    setRecording(true);
  }

  async function upload(type: string) {
    const blob = new Blob(chunksRef.current, { type });
    chunksRef.current = [];
    if (blob.size === 0) return setLive("");
    const ext = type.includes("ogg") ? "ogg" : type.includes("mp4") ? "mp4" : "webm";
    setTranscribing(true);
    try {
      const form = new FormData();
      form.append("audio", new File([blob], `speech.${ext}`, { type }));
      const res = await fetch("/api/transactions/transcribe", { method: "POST", body: form });
      const data = (await res.json().catch(() => null)) as { text?: string; error?: string } | null;
      if (data?.text) onText(data.text);
      else toast.error(data?.error ?? "Couldn't transcribe. Try again or type it.");
    } catch {
      toast.error("Transcription failed. Type your message instead.");
    } finally {
      setTranscribing(false);
      setLive("");
    }
  }

  function toggle() {
    if (recording) {
      stopLivePreview();
      recorderRef.current?.stop();
      recorderRef.current = null;
      setRecording(false);
    } else {
      void start();
    }
  }

  return { recording, transcribing, live, toggle };
}
