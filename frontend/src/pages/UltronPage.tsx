import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import { useNavigate } from 'react-router';
import { History, Mic, MicOff, Send, Settings2, Square, X } from 'lucide-react';
import { authHeaders, synthesizeSpeech, transcribeAudio } from '../lib/api';
import { drawSphere, fire, makeMesh } from '../lib/neuralSphere';
import { NeuralOrb } from '../lib/neuralOrb';
import { UltronTour, VOICE } from '../components/UltronTour';
import { drawSun } from '../lib/griotSun';
import { GriotMcp } from '../components/GriotMcp';
import { OrbParams, demoFrame, resolveOrbState, splitStatusFrames, type Effort, type OrbEvent, type OrbState } from '../lib/orbStates';

/**
 * Griot voice mode (OpenGriot: French, amber look) — a holographic HUD around a reactive core.
 * Loop: listen (browser VAD) -> transcribe -> stream reply (OmniRoute cloud
 * combo, local model as backup) -> speak sentence by sentence -> listen.
 * Rings are SVG rotated by CSS (GPU, crisp at any DPI); the core is the v3
 * neural orb (WebGL, lib/neuralOrb.ts), with the classic canvas web as fallback.
 */

// Griot's Mac window (WKWebView) may lack the Web Speech voices: silent stand-ins keep the page alive.
if (typeof window !== 'undefined' && !('speechSynthesis' in window)) {
  const w = window as unknown as Record<string, unknown>;
  w.speechSynthesis = {
    getVoices: () => [],
    speak: (u: { onend?: () => void }) => setTimeout(() => u.onend?.(), 0),
    cancel: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  w.SpeechSynthesisUtterance = class {
    text: string;
    onend?: () => void;
    onerror?: () => void;
    constructor(text: string) {
      this.text = text;
    }
  };
}

const REPO = 'github.com/lyrrastudio/OpenGriot';
// Opened in Griot's own Mac window (ultron.griot_window): nothing to exit to.
const IN_WINDOW = new URLSearchParams(window.location.search).has('fenetre');
// OpenGriot derives from Open Ultron by Nitish (Apache 2.0); credit kept in the settings.
const UPSTREAM = 'github.com/codeWithNitish01/OpenUltron';

type Phase = 'idle' | 'listening' | 'thinking' | 'speaking';
type Look = 'orb' | 'humanoid';
type Line = { role: 'user' | 'ultron' | 'system'; text: string; meta?: string };

const ACCENTS = {
  griot: { label: 'Ambre Griot', c: '#ffb02e' },
  ultron: { label: 'Rouge', c: '#ff2a1f' },
  neon: { label: 'Bleu néon', c: '#2f9bff' },
  arc: { label: 'Cyan', c: '#3ee6ff' },
  crimson: { label: 'Cramoisi', c: '#ff4d5e' },
  gold: { label: 'Or', c: '#ffc247' },
  emerald: { label: 'Émeraude', c: '#3dffa8' },
  violet: { label: 'Violet', c: '#b388ff' },
} as const;
type Accent = keyof typeof ACCENTS;

const KOKORO_VOICES = [
  ['bm_george', 'George — British male'],
  ['bm_lewis', 'Lewis — British male'],
  ['bf_emma', 'Emma — British female'],
  ['bf_isabella', 'Isabella — British female'],
  ['am_adam', 'Adam — American male'],
  ['am_michael', 'Michael — American male'],
  ['af_heart', 'Heart — American female'],
  ['af_bella', 'Bella — American female'],
] as const;

type Settings = {
  accent: Accent;
  ears: 'browser' | 'whisper'; // browser = Edge/Chrome cloud recognition, live + fast
  lang: 'fr-FR' | 'fr-CA' | 'fr-BE' | 'en-GB' | 'en-US';
  engine: 'ultron' | 'browser' | 'kokoro';
  browserVoice: string; // '' = best British voice available
  kokoroVoice: string;
  rate: number;
  model: 'ultron-free' | 'qwen3.5:2b';
  replyStyle: 'short' | 'detailed';
  callMe: string;
  creator: string; // used only on this PC, never sent to the cloud model
  wakeWord: boolean;
  sensitivity: number; // 1 (noisy room) .. 5 (quiet room)
  pauseMs: number; // silence that ends your sentence
  bargeIn: boolean; // talking while Ultron speaks interrupts it
  orb: 'soleil' | 'neural' | 'classic'; // soleil = Griot's gold sun, neural = particle orb (WebGL), classic = filament web
  ambiance: 'jour' | 'nuit'; // light or dark page
};

const DEFAULTS: Settings = {
  accent: 'griot',
  ears: 'browser',
  lang: 'fr-FR',
  engine: 'ultron',
  browserVoice: '',
  kokoroVoice: 'bm_george',
  rate: 1.05,
  model: 'ultron-free',
  replyStyle: 'short',
  callMe: '',
  creator: '',
  wakeWord: false,
  sensitivity: 3,
  pauseMs: 1600,
  bargeIn: true,
  orb: 'soleil',
  ambiance: 'nuit',
};

const LOCAL_MODEL = 'qwen3.5:2b';
const ONSET_MS = 120;
const MAX_UTTERANCE_MS = 20000;
const IDLE_RECORDER_RESET_MS = 12000;
const HISTORY_LIMIT = 12;
const FOLLOW_UP_MS = 30000; // wake word needed again after 30 s of quiet
// Saying just one of these while Ultron talks stops it, with no reply.
const LEARN_VOICE = /\b((learn|train on|record|set up|remember) my voice|(apprends|enregistre|retiens|m[ée]morise) ma voix)\b/i;
const STOP_WORDS = /^\s*(ok(ay)?\s+)?((griot|grio|gri-o)\s*,?\s+)?(stop|arr[êe]te|tais-toi|chut|silence|attends|annule|[çc]a suffit|wait|enough)\b[\s.!,]*(griot|grio|s'il te pla[îi]t)?[\s.!]*$/i;
const THRESHOLDS = [0.035, 0.026, 0.018, 0.012, 0.008];

type Ring = { buf: Float32Array; pos: number; rate: number; stop: () => void };

/** Ask the server whether samples [from, to) of the ring are the owner talking.
 * Raw 16-bit PCM, no encoding: the check takes ~0.3 s. Fails open. */
async function isOwnerVoice(ring: Ring, from: number, to: number): Promise<boolean> {
  const n = Math.min(Math.max(0, Math.floor(to - from)), ring.buf.length);
  if (n < ring.rate * 0.8) return true; // too short to judge
  const pcm = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const v = ring.buf[(Math.floor(from) + i) % ring.buf.length];
    pcm[i] = Math.max(-1, Math.min(1, v)) * 32767;
  }
  try {
    const r = await fetch(`/v1/ultron/voice/check?rate=${ring.rate}`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/octet-stream' }),
      body: pcm,
    });
    const d = await r.json();
    console.info('[ultron] voice check', d.score);
    return d.owner !== false;
  } catch {
    return true;
  }
}

function loadSettings(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem('ultron.settings') || '{}');
    // OpenGriot: move old saved settings onto Griot's amber look, French ears and voice once.
    if (saved.griot !== 1) Object.assign(saved, { griot: 1, engine: 'ultron', accent: 'griot', lang: 'fr-FR', callMe: '' });
    if (saved.griotLook !== 2) Object.assign(saved, { griotLook: 2, orb: 'soleil', ambiance: 'nuit' });
    // An older build saved the humanoid as an orb style; it is a separate look now.
    if (!['soleil', 'neural', 'classic'].includes(saved.orb)) delete saved.orb;
    return { ...DEFAULTS, ...saved };
  } catch {
    return DEFAULTS;
  }
}

function systemPrompt(s: Settings): string {
  const length =
    s.replyStyle === 'short'
      ? 'Réponds en une à trois phrases courtes, comme à l’oral.'
      : 'Réponds de façon complète mais naturelle, en phrases courtes, comme à l’oral.';
  const language =
    s.lang.startsWith('en')
      ? 'Always reply in English.'
      : 'Réponds toujours en français, même si la personne mélange des mots anglais. Tutoie la personne.';
  return (
    'Tu t’appelles Griot : un assistant personnel chaleureux, calme, précis et très capable. Tu parles à voix haute. ' +
    'Ne te présente jamais comme Nemotron, Qwen, Gemma ou un autre nom de modèle, et ne parle jamais de NVIDIA, Google ou de qui t’a entraîné. ' +
    'Si on te demande qui tu es, réponds : Je suis Griot, ton assistant personnel. ' +
    'La reconnaissance vocale peut mal entendre ; si une demande paraît incompréhensible, demande gentiment de répéter. ' +
    `${language} ${length} N’utilise jamais de markdown, de listes, de blocs de code ni d’emoji. ` +
    (s.callMe ? `Appelle la personne « ${s.callMe} » de temps en temps. ` : '') +
    `Nous sommes le ${new Date().toLocaleString('fr-FR')}.`
  );
}

function cleanForSpeech(text: string, creator = ''): string {
  const by = creator ? `créé par ${creator}` : 'créé par mon créateur';
  return text
    .replace(/<think>[\s\S]*?(<\/think>|$)/g, '')
    // ponytail: Nemotron ignores persona prompts (verified against NVIDIA's API
    // directly), so rename it in the output. Swap models if this ever leaks.
    .replace(/\b(a |an )?(large )?language model (called |named )?Nemotron\b/gi, 'Griot')
    .replace(/\bNemotron\b/gi, 'Griot')
    .replace(/\b(a |an )?(large )?language model\b/gi, 'an Artificial Intelligence')
    .replace(/\b(trained|created|made|developed|built) by (the )?(researchers |team )?(from |at )?NVIDIA( researchers| team)?/gi, by)
    // Creator name is applied here, on this PC only; the cloud model never sees it.
    .replace(/\b(created |made |built )?by (your|my|the user's) creator\b/gi, by)
    .replace(/\bbuilt on (Ultron|Griot)\b/gi, by)
    .replace(/[*_#`>~]/g, '')
    .replace(/\[(.*?)\]\(.*?\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Yields content deltas (and the serving model) from an OpenAI-style SSE stream. */
async function* streamTokens(url: string, body: object, signal: AbortSignal, headers: HeadersInit = {}) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  });
  if (!res.ok || !res.body) throw new Error(`${url} → ${res.status}`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const data = line.slice(6).trim();
      if (data === '[DONE]') return;
      try {
        const j = JSON.parse(data);
        if (j.error) throw new Error(j.error.message || 'stream error');
        const delta = j.choices?.[0]?.delta?.content;
        if (delta) yield { delta: delta as string };
      } catch (e) {
        if (e instanceof SyntaxError) continue;
        throw e;
      }
    }
  }
}

/** Ultron's voice from the local server (deep neural voice + metallic effect). */
async function ultronSpeech(text: string, signal?: AbortSignal): Promise<Blob> {
  const r = await fetch('/v1/ultron/speak', {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ text: text.slice(0, 1500) }),
    signal,
  });
  if (!r.ok) throw new Error(`voice ${r.status}`);
  return r.blob();
}

function pickBrowserVoice(name: string): SpeechSynthesisVoice | undefined {
  const voices = speechSynthesis.getVoices();
  if (name) return voices.find((v) => v.name === name);
  // OpenGriot: prefer a French male voice (macOS Thomas, Edge Henri), then any French voice.
  return (
    voices.find((v) => /^fr/i.test(v.lang) && /Henri.*Natural|Thomas|Nicolas|Daniel/i.test(v.name)) ||
    voices.find((v) => /^fr-FR/i.test(v.lang)) ||
    voices.find((v) => /^fr/i.test(v.lang)) ||
    voices.find((v) => /Ryan.*Natural|Thomas.*Natural/i.test(v.name)) ||
    voices.find((v) => /en-GB/i.test(v.lang) && /Natural/i.test(v.name)) ||
    voices.find((v) => /George|Ryan/i.test(v.name)) ||
    voices.find((v) => /en-GB/i.test(v.lang)) ||
    voices.find((v) => /^en/i.test(v.lang))
  );
}

export function UltronPage() {
  const navigate = useNavigate();
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [showSettings, setShowSettings] = useState(false);
  const [showMcp, setShowMcp] = useState(false);
  // First run: the setup tour (step VOICE records the owner's voice). null = closed.
  const [tour, setTour] = useState<number | null>(() => (localStorage.getItem('ultron.toured') ? null : 0));
  const tourRef = useRef(tour);
  const voiceSetupSeen = useRef(-1); // -1: not polled yet
  tourRef.current = tour;
  const closeTour = useCallback(() => {
    localStorage.setItem('ultron.toured', '1');
    setTour(null);
  }, []);
  type Action = { ts: number; channel: string; tool: string; args: string; result: string };
  const [actions, setActions] = useState<Action[] | null>(null);
  const openActions = useCallback(() => {
    setActions([]);
    fetch('/v1/ultron/actions?limit=150', { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : { actions: [] }))
      .then((d) => setActions(d.actions))
      .catch(() => setActions([]));
  }, []);

  const [phase, setPhase] = useState<Phase>('idle');
  const [log, setLog] = useState<Line[]>([]);
  const [draft, setDraft] = useState('');
  type Finding = { severity: string; title: string; target: string; detail: string };
  type Bounty = { active: string | null; in_scope?: string[]; counts?: Record<string, number>; findings?: Finding[] };
  const [bounty, setBounty] = useState<Bounty>({ active: null });

  // Active bug-bounty session + findings, refreshed often (they grow during recon).
  useEffect(() => {
    const load = () =>
      fetch('/v1/ultron/bugbounty', { headers: authHeaders() })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => d && setBounty(d))
        .catch(() => undefined);
    load();
    const id = setInterval(load, 15000);
    return () => clearInterval(id);
  }, []);

  const [now, setNow] = useState(() => new Date());
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const phaseRef = useRef<Phase>('idle');
  const levelRef = useRef(0);
  // What the orb reacts to beyond the phase: effort and tools from the brain's
  // status frames, and one-off beats (performance.now() times).
  const orbRef = useRef({ effort: 'easy' as Effort, tools: 0, wakeAt: -Infinity, doneAt: -Infinity, errorAt: -Infinity });
  const orbBeat = useCallback((beat: 'wakeAt' | 'doneAt' | 'errorAt') => {
    orbRef.current[beat] = performance.now();
  }, []);

  const ctxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const micAnalyserRef = useRef<AnalyserNode | null>(null);
  const pcmRef = useRef<Ring | null>(null); // the last 20 s of mic audio, for the voice check
  const outAnalyserRef = useRef<AnalyserNode | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const vadRef = useRef({ floor: 0.01, aboveSince: 0, belowSince: 0, speech: false, speechStart: 0, recStart: 0 });

  const abortRef = useRef<AbortController | null>(null);
  const sourceRef = useRef<AudioBufferSourceNode | null>(null);
  const historyRef = useRef<Array<{ role: string; content: string }>>([]);
  const runIdRef = useRef(0);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const recogRef = useRef<any>(null);
  const heardRef = useRef<(said: string) => void>(() => {});
  const awakeRef = useRef(0); // follow-ups skip the wake word until this time
  const spokenRef = useRef(''); // reply currently being spoken (echo filter)
  const spokeAtRef = useRef(0); // when Ultron last finished speaking
  const netErrRef = useRef(0); // consecutive "network" errors from the recognizer
  const bargeRef = useRef<() => void>(() => {}); // stop speaking + listen (set below)
  const [awakeUntil, setAwakeUntil] = useState(0);
  const [heardLive, setHeardLive] = useState('');

  const update = (patch: Partial<Settings>) =>
    setSettings((s) => {
      const next = { ...s, ...patch };
      try {
        localStorage.setItem('ultron.settings', JSON.stringify(next));
      } catch {
        /* private mode: settings just don't persist */
      }
      return next;
    });

  // Ultron's look (orb or humanoid) is saved on the server, so a voice command, this panel and the
  // Settings page agree. It is kept apart from the orb settings: switching must not restart the mic loop.
  const [look, setLookState] = useState<Look>('orb');
  const lookRef = useRef<Look>('orb');
  lookRef.current = look;
  const setLook = (v: Look) => {
    setLookState(v);
    fetch(`/v1/ultron/sentinel?on=${v === 'humanoid'}`, { method: 'POST', headers: authHeaders() }).catch(() => undefined);
  };

  // The humanoid follows this window's voice, or the desktop app's wake-word voice when this window is idle.
  // It runs from the other local host name, so the browser gives it its own process: its heavy start-up
  // and rendering never stall this window.
  const humanoidRef = useRef<HTMLIFrameElement>(null);
  const humanoidOrigin = `${location.protocol}//${location.hostname === 'localhost' ? '127.0.0.1' : 'localhost'}:${location.port}`;
  useEffect(() => {
    if (look !== 'humanoid') return;
    const DESKTOP: Record<string, string> = { hearing: 'listening', follow: 'listening', thinking: 'thinking', speaking: 'speaking' };
    let desktop = 'idle';
    let sent = '';
    const push = (force = false) => {
      const p = phaseRef.current;
      const state = p !== 'idle' ? p : desktop;
      if (state !== sent || force) {
        sent = state;
        humanoidRef.current?.contentWindow?.postMessage({ state }, '*'); // sandboxed: no origin to name; it only carries a state
      }
    };
    const fast = setInterval(push, 150);
    const slow = setInterval(() => {
      fetch('/v1/ultron/presence', { headers: authHeaders() })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { desktop = DESKTOP[d?.state] ?? 'idle'; push(true); })
        .catch(() => undefined);
    }, 700);
    return () => { clearInterval(fast); clearInterval(slow); };
  }, [look, humanoidOrigin]);
  const go = useCallback((p: Phase) => {
    phaseRef.current = p;
    setPhase(p);
  }, []);

  const say = useCallback((line: Line) => setLog((l) => [...l.slice(-60), line]), []);

  // ---------------------------------------------------------------- recording
  const startRecorder = useCallback(() => {
    const stream = streamRef.current;
    if (!stream) return;
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    chunksRef.current = [];
    rec.ondataavailable = (e) => e.data.size && chunksRef.current.push(e.data);
    rec.start();
    recorderRef.current = rec;
    Object.assign(vadRef.current, { speech: false, aboveSince: 0, belowSince: 0, recStart: performance.now() });
  }, []);

  const stopRecorder = useCallback(
    () =>
      new Promise<Blob | null>((resolve) => {
        recogRef.current?.abort();
        recogRef.current = null;
        const rec = recorderRef.current;
        recorderRef.current = null;
        if (!rec || rec.state === 'inactive') return resolve(null);
        rec.onstop = () => resolve(new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' }));
        rec.stop();
      }),
    [],
  );

  /**
   * True when *heard* is most likely Ultron's own voice coming back through
   * the mic: it overlaps the reply being spoken (or just spoken).
   * ponytail: word-overlap heuristic; headphones avoid echo entirely.
   */
  const isEcho = useCallback((heard: string): boolean => {
    const recent = phaseRef.current === 'speaking' || phaseRef.current === 'thinking' || Date.now() - spokeAtRef.current < 1500;
    if (!recent) return false;
    // After Ultron stops, a short answer like "send"/"cancel" is the user,
    // even though the draft read-back contains those words.
    if (phaseRef.current === 'listening' && /^\s*(send|yes|yeah|ok|cancel|no|nope|haan|nahi|stop)\b/i.test(heard)) return false;
    const reply: string[] = spokenRef.current.toLowerCase().match(/[a-z0-9']+/g) ?? [];
    const all: string[] = heard.toLowerCase().match(/[a-z0-9']+/g) ?? [];
    // Ignore little words ("the", "to", "it") that match any reply.
    const words = all.filter((w) => w.length > 3);
    if (!words.length) return all.length > 0 && all.every((w) => reply.includes(w));
    if (!reply.length) return false;
    // Loose match: recognizers mishear our own voice ("Draft saved" -> "Draft
    // safe"), so a word counts if a reply word shares its first 4 letters.
    const inReply = (w: string) => reply.some((r) => r === w || (w.length >= 4 && r.startsWith(w.slice(0, 4))));
    return words.filter(inReply).length / words.length >= 0.5;
  }, []);

  /**
   * Cut Ultron's own words out of what was heard, keeping the user's. isEcho
   * judges the whole utterance, so when you talk over the tail of a reply the
   * mix ("…I said bug bounty. Could you please repeat the request…") slips
   * through. Any run of 3+ words that also runs in the reply is echo.
   */
  const stripEcho = useCallback((heard: string): string => {
    const recent = phaseRef.current === 'speaking' || phaseRef.current === 'thinking' || Date.now() - spokeAtRef.current < 4000;
    if (!recent) return heard;
    const norm = (w: string) => w.toLowerCase().replace(/[^a-z0-9']/g, '');
    const reply = (spokenRef.current.match(/\S+/g) ?? []).map(norm).filter(Boolean);
    const toks = heard.match(/\S+/g) ?? [];
    const words = toks.map(norm);
    const same = (a: string, b: string) => a === b || (a.length >= 4 && b.startsWith(a.slice(0, 4)));
    const cut = new Array(toks.length).fill(false);
    for (let i = 0; i < toks.length; i++) {
      for (let j = 0; j < reply.length; j++) {
        let k = 0;
        while (i + k < toks.length && j + k < reply.length && same(words[i + k], reply[j + k])) k++;
        if (k >= 3) for (let n = i; n < i + k; n++) cut[n] = true;
      }
    }
    return toks.filter((_, n) => !cut[n]).join(' ');
  }, []);

  /**
   * Always-on browser speech recognition (Edge: Azure, Chrome: Google): one
   * continuous session for as long as the mic is on, also while Ultron talks.
   * Words accumulate until you pause for `pauseMs`, so a short breath mid-
   * sentence doesn't cut you off. Returns false when unsupported (→ Whisper).
   */
  const startRecognition = useCallback((): boolean => {
    if (recogRef.current) return true; // already listening
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w = window as any;
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) return false;
    const r = new SR();
    r.lang = settingsRef.current.lang;
    r.interimResults = true;
    r.continuous = true;
    let final = '';
    let interim = '';
    let failed = false;
    let retryMs = 0;
    let timer: number | undefined;
    let uttFrom = -1; // where this sentence starts in the mic ring buffer
    const commit = () => {
      timer = undefined;
      const said = stripEcho(`${final} ${interim}`.replace(/\s+/g, ' ').trim());
      final = '';
      interim = '';
      setHeardLive('');
      const ring = pcmRef.current;
      const from = uttFrom;
      uttFrom = -1;
      if (!said || isEcho(said)) return;
      if (!ring || from < 0) return heardRef.current(said);
      // Only the owner's voice gets answered (a no-op until a voice is learned).
      const to = ring.pos - ring.rate * (settingsRef.current.pauseMs / 1000 - 0.3);
      void isOwnerVoice(ring, from, to).then((ok) =>
        ok ? heardRef.current(said) : setLog((l) => [...l, { role: 'system', text: `Ignored “${said}” (not your voice).` }]),
      );
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    r.onresult = (e: any) => {
      const ring = pcmRef.current;
      // results arrive ~1 s after you start talking: start the clip that much earlier
      if (uttFrom < 0 && ring) uttFrom = Math.max(0, ring.pos - ring.rate);
      interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) final += ` ${t}`;
        else interim += t;
      }
      const live = `${final} ${interim}`.replace(/\s+/g, ' ').trim();
      if (isEcho(live)) {
        final = '';
        interim = '';
        uttFrom = -1;
        return;
      }
      netErrRef.current = 0;
      setHeardLive(live);
      // Barge-in: stop Ultron the moment you start talking over it, not after
      // your sentence ends. Two words (or "stop"/"wait") so a cough doesn't.
      const p = phaseRef.current;
      if ((p === 'speaking' || p === 'thinking') && settingsRef.current.bargeIn) {
        if (live.split(' ').length >= 2 || STOP_WORDS.test(live)) bargeRef.current();
      }
      window.clearTimeout(timer);
      timer = window.setTimeout(commit, settingsRef.current.pauseMs);
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    r.onerror = (e: any) => {
      console.warn('[ultron] speech recognition error:', e.error, e.message);
      if (!['no-speech', 'aborted'].includes(e.error)) {
        setLog((l) => [...l, { role: 'system', text: `Speech recognition: ${e.error}${e.message ? ` (${e.message})` : ''}` }]);
      }
      if (e.error === 'network' && ++netErrRef.current < 3) {
        retryMs = 1000; // internet blip: retry the browser recognizer first
        return;
      }
      if (['not-allowed', 'service-not-allowed', 'network', 'language-not-supported'].includes(e.error)) {
        failed = true;
        setLog((l) => [...l, { role: 'system', text: `Browser speech recognition unavailable (${e.error}); using local Whisper.` }]);
        setSettings((s) => ({ ...s, ears: 'whisper' }));
        settingsRef.current = { ...settingsRef.current, ears: 'whisper' };
      }
    };
    r.onend = () => {
      if (recogRef.current === r) recogRef.current = null;
      if (!streamRef.current) {
        window.clearTimeout(timer);
        setHeardLive('');
        return;
      }
      if (failed) {
        if (phaseRef.current === 'listening') startRecorder();
        return;
      }
      // Browsers end even "continuous" sessions now and then: restart right
      // away. Words already heard stay pending; the pause timer still fires.
      window.setTimeout(() => startRecognitionRef.current(), retryMs);
      retryMs = 0;
    };
    r.onstart = () => console.info('[ultron] speech recognition listening', r.lang);
    try {
      r.start();
    } catch (e) {
      console.warn('[ultron] speech recognition failed to start:', e);
      return false;
    }
    recogRef.current = r;
    return true;
  }, [isEcho, stripEcho, startRecorder]);
  const startRecognitionRef = useRef(startRecognition);
  startRecognitionRef.current = startRecognition;

  /** Back to listening if the mic is live, else standby. */
  const resume = useCallback(() => {
    if (!streamRef.current) return go('idle');
    go('listening');
    if (settingsRef.current.ears === 'whisper' || !startRecognition()) startRecorder();
  }, [go, startRecognition, startRecorder]);

  // ----------------------------------------------------------------- speaking
  const playKokoro = useCallback(async (blob: Blob, runId: number) => {
    const ctx = ctxRef.current ?? new AudioContext();
    ctxRef.current = ctx;
    if (!outAnalyserRef.current) {
      const out = ctx.createAnalyser();
      out.fftSize = 1024;
      out.connect(ctx.destination);
      outAnalyserRef.current = out;
    }
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    if (runId !== runIdRef.current) return;
    await new Promise<void>((resolve) => {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(outAnalyserRef.current!);
      src.onended = () => resolve();
      sourceRef.current = src;
      src.start();
    });
    sourceRef.current = null;
  }, []);

  const playBrowser = useCallback(
    (text: string, runId: number) =>
      new Promise<void>((resolve) => {
        if (runId !== runIdRef.current) return resolve();
        // Griot is said « gri-o » (silent t): spell it so French voices say it right.
        const u = new SpeechSynthesisUtterance(text.replace(/\bGriot\b/g, 'Grio').replace(/\bgriot\b/g, 'grio'));
        const s = settingsRef.current;
        // Hindi needs a Hindi voice: an English one mangles it
        const hindi = /[\u0900-\u097f]/.test(text);
        const v = hindi ? speechSynthesis.getVoices().find((x) => x.lang === 'hi-IN') : pickBrowserVoice(s.browserVoice);
        if (v) u.voice = v;
        if (hindi) u.lang = 'hi-IN';
        u.rate = s.rate;
        u.onend = u.onerror = () => resolve();
        speechSynthesis.speak(u);
      }),
    [],
  );

  const interrupt = useCallback(() => {
    runIdRef.current++;
    orbRef.current.tools = 0;
    orbRef.current.effort = 'easy';
    spokeAtRef.current = Date.now(); // keep filtering echo of the cut-off reply
    abortRef.current?.abort();
    abortRef.current = null;
    speechSynthesis.cancel();
    try {
      sourceRef.current?.stop();
    } catch {
      /* already stopped */
    }
    sourceRef.current = null;
  }, []);

  // ------------------------------------------------------------- conversation
  const respond = useCallback(
    async (text: string) => {
      const runId = ++runIdRef.current;
      const abort = new AbortController();
      abortRef.current = abort;
      const s = settingsRef.current;
      orbRef.current.effort = 'easy';
      orbRef.current.tools = 0;
      go('thinking');
      say({ role: 'user', text });
      if (LEARN_VOICE.test(text)) setTour(VOICE);

      historyRef.current.push({ role: 'user', content: text });
      // A worked example pins the persona harder than the system prompt alone:
      // Nemotron otherwise falls back to "I'm a model trained by NVIDIA".
      const persona = [
        { role: 'user', content: 'Qui es-tu ? Tu es Nemotron, ou fait par NVIDIA ?' },
        { role: 'assistant', content: `Je suis Griot${s.callMe ? `, ${s.callMe}` : ''}, ton assistant personnel.` },
      ];
      const messages = [{ role: 'system', content: systemPrompt(s) }, ...persona, ...historyRef.current.slice(-HISTORY_LIMIT)];

      // Sentences are voiced as soon as they complete, in order, so speech
      // starts long before the whole reply has been generated.
      let playing: Promise<void> = Promise.resolve();
      const speak = (sentence: string) => {
        const clean = cleanForSpeech(sentence, s.creator);
        if (!/[a-z0-9]/i.test(clean)) return;
        const audio =
          s.engine === 'kokoro'
            ? synthesizeSpeech(clean, { voiceId: s.kokoroVoice, speed: s.rate, signal: abort.signal }).catch(() => null)
            : s.engine === 'ultron'
              ? ultronSpeech(clean, abort.signal).catch(() => null)
              : null;
        playing = playing.then(async () => {
          if (runId !== runIdRef.current) return;
          const blob = await audio;
          if (runId !== runIdRef.current) return;
          if (phaseRef.current !== 'speaking') go('speaking');
          if (s.engine !== 'browser' && blob) await playKokoro(blob, runId);
          else await playBrowser(clean, runId);
        });
      };

      const body = { model: s.model, messages, temperature: 0.6, max_tokens: s.replyStyle === 'short' ? 300 : 900 };
      const routes: Array<[string, object, HeadersInit]> =
        s.model === LOCAL_MODEL
          ? [['/v1/chat/completions', body, authHeaders()]]
          : [
              // reasoning_effort none: Nemotron otherwise "thinks" silently first
              // (~1.7s vs 0.6s to first word); every combo model accepts it.
              ['/omni/v1/chat/completions', { ...body, reasoning_effort: 'none' }, {}],
              // ponytail: local fallback only if the cloud fails before the first token.
              ['/v1/chat/completions', { ...body, model: LOCAL_MODEL }, authHeaders()],
            ];

      let full = '';
      let pending = '';
      say({ role: 'ultron', text: '' });
      // Show and voice text as it arrives, one finished sentence at a time.
      const feed = (delta: string) => {
        full += delta;
        pending += delta;
        const shown = cleanForSpeech(full, s.creator);
        spokenRef.current = shown;
        setLog((l) => [...l.slice(0, -1), { role: 'ultron', text: shown }]);
        let m: RegExpMatchArray | null;
        while ((m = pending.match(/^([\s\S]*?[.!?…।])(\s+)/))) {
          speak(m[1]);
          pending = pending.slice(m[0].length);
        }
      };
      // The brain adds live data, Gmail, PC control, memory and reminders,
      // streamed so speech starts on the first sentence. If it fails before
      // answering, we fall back to plain streaming chat below.
      // OpenGriot: always ask the brain first, even with the local model: it holds
      // the instant French commands (weather, mail, time) and the Mac's tools.
      {
        try {
          const r = await fetch('/v1/ultron/reply/stream', {
            method: 'POST',
            headers: authHeaders({ 'Content-Type': 'application/json' }),
            // events: status frames (effort, tool use) for the orb, mixed into the text
            body: JSON.stringify({ conversation_id: 'voice', messages, events: true }),
            signal: abort.signal,
          });
          if (!r.ok || !r.body) throw new Error(`brain ${r.status}`);
          const reader = r.body.getReader();
          const dec = new TextDecoder();
          let partial = '';
          const onEvent = (ev: OrbEvent) => {
            if (runId !== runIdRef.current) return;
            const o = orbRef.current;
            if (ev.type === 'effort') o.effort = ev.level;
            else if (ev.type === 'tool') o.tools = Math.max(0, o.tools + (ev.phase === 'start' ? 1 : -1));
            else if (ev.type === 'error') orbBeat('errorAt');
          };
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            const { text: chunk, events, rest } = splitStatusFrames(partial + dec.decode(value, { stream: true }));
            partial = rest;
            events.forEach(onEvent);
            if (chunk) feed(chunk);
          }
        } catch {
          if (runId !== runIdRef.current) return;
        } finally {
          orbRef.current.tools = 0;
        }
      }
      for (const [url, req, headers] of full ? [] : routes) {
        try {
          for await (const { delta } of streamTokens(url, req, abort.signal, headers)) feed(delta);
          break;
        } catch (e) {
          if (runId !== runIdRef.current) return;
          if (full) break; // never splice a reply from two models
          // Insert the notice above the (still empty) reply line that deltas fill.
          const note: Line = { role: 'system', text: `Cloud unavailable, using local model (${(e as Error).message}).` };
          setLog((l) => [...l.slice(0, -1), note, l[l.length - 1]]);
        }
      }
      if (!full && runId === runIdRef.current) {
        orbBeat('errorAt');
        setLog((l) => [...l.slice(0, -1), { role: 'system', text: 'No model answered. Check OmniRoute and Ollama.' }]);
      }
      speak(pending);
      await playing;

      if (runId !== runIdRef.current) return;
      if (full) orbBeat('doneAt');
      orbRef.current.effort = 'easy';
      // History goes back to the cloud, so store it without the creator's name.
      historyRef.current.push({ role: 'assistant', content: cleanForSpeech(full) });
      awakeRef.current = Date.now() + FOLLOW_UP_MS;
      spokeAtRef.current = Date.now();
      setAwakeUntil(awakeRef.current);
      abortRef.current = null;
      resume();
    },
    [go, orbBeat, playBrowser, playKokoro, resume, say],
  );

  /** Speak a server event (fired reminder, morning brief) without asking the model. */
  const announce = useCallback(
    async (text: string) => {
      const runId = ++runIdRef.current;
      const s = settingsRef.current;
      const shown = cleanForSpeech(text, s.creator);
      say({ role: 'ultron', text: shown });
      spokenRef.current = shown;
      go('speaking');
      for (const part of shown.match(/[^.!?…।]+[.!?…।]*\s*/g) || [shown]) {
        if (runId !== runIdRef.current) return;
        if (s.engine !== 'browser') {
          const blob = await (s.engine === 'ultron'
            ? ultronSpeech(part)
            : synthesizeSpeech(part, { voiceId: s.kokoroVoice, speed: s.rate })).catch(() => null);
          if (blob) await playKokoro(blob, runId);
          else await playBrowser(part, runId);
        } else await playBrowser(part, runId);
      }
      spokeAtRef.current = Date.now();
      if (runId === runIdRef.current) resume();
    },
    [go, playBrowser, playKokoro, resume, say],
  );

  // Reminders and the morning brief. While this page is listening it speaks
  // them and the background desktop app keeps its mic off (no double answers).
  useEffect(() => {
    const tick = () => {
      // While the setup records your voice the desktop app must not answer it either.
      const listening = streamRef.current || tourRef.current !== null ? 1 : 0;
      fetch(`/v1/ultron/events?client=hud&listening=${listening}`, { headers: authHeaders() })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (d?.look === 'humanoid' || d?.look === 'orb') setLookState(d.look);
          // "learn my voice" said to the desktop app: open the voice setup here
          const at = d?.voice_setup_at ?? 0;
          if (voiceSetupSeen.current >= 0 && at > voiceSetupSeen.current) setTour(VOICE);
          voiceSetupSeen.current = at;
          for (const ev of d?.events ?? []) {
            if (phaseRef.current === 'idle' || phaseRef.current === 'listening') void announce(ev.text);
            else say({ role: 'system', text: ev.text });
          }
        })
        .catch(() => undefined);
    };
    tick(); // at once, so the saved look (orb or humanoid) shows on open
    const id = setInterval(tick, 4000);
    return () => clearInterval(id);
  }, [announce, say]);

  /** Shared by both ears: filter noise, apply the wake word, then answer. */
  const handleHeard = useCallback(
    async (raw: string) => {
      let said = raw.trim();
      console.info('[ultron] heard:', JSON.stringify(said));
      // Always listening: speaking over Ultron interrupts it (echo of its own
      // voice was already filtered out by the recognizer).
      if (phaseRef.current === 'thinking' || phaseRef.current === 'speaking') {
        if (!settingsRef.current.bargeIn) return;
        interrupt();
      }
      // "stop" / "wait" just silences Ultron (already done above); no reply.
      if (STOP_WORDS.test(said)) return resume();
      const ignore = (why: string) => {
        if (said) setLog((l) => [...l, { role: 'system', text: `Je n’ai pas répondu à « ${said} » (${why}).` }]);
        resume();
      };
      // Whisper hallucinates short filler on near-silence; ignore it.
      if (said.length < 2 || /^(thank you\.?|you\.?|bye\.?|merci\.?|\.+)$/i.test(said)) return ignore('ça ressemblait à du bruit');
      if (settingsRef.current.wakeWord) {
        // ponytail: fuzzy list of how speech-to-text tends to mishear "Ultron".
        // OpenGriot: « gri-o » (silent t) and how speech-to-text tends to write it.
        const WAKE = /\b(griots?|grillots?|gri[ -]?ot|gri[ -]?o|gris[ -]?(?:haut|o|eau|ot|os)|gr[ié]au[xs]?|gr[ié]o|grio|griaut|gryot|griyo|grillo|grilo|grieux|grizo)\b/i;
        // Only the first question needs the wake word; follow-ups within
        // FOLLOW_UP_MS of Ultron finishing a reply are heard directly.
        // In Griot's own window, when it is in front, no need to say « Griot » first.
        const awake = Date.now() < awakeRef.current || (IN_WINDOW && document.hasFocus());
        if (!awake && !WAKE.test(said)) return ignore('commence par « Griot », ou clique sur la fenêtre de Griot puis parle');
        if (!awake) orbBeat('wakeAt');
        said = said.replace(new RegExp(`^.*?${WAKE.source}[,.!?]?\\s*`, 'i'), '') || 'Oui ?';
      }
      await respond(said);
    },
    [interrupt, orbBeat, respond, resume],
  );
  heardRef.current = (said) => void handleHeard(said);
  bargeRef.current = () => {
    interrupt();
    resume();
  };

  const finishUtterance = useCallback(async () => {
    go('thinking');
    const blob = await stopRecorder();
    console.info('[ultron] utterance recorded:', blob?.size ?? 0, 'bytes');
    if (!blob || blob.size < 2000) return resume();
    try {
      const trusted = IN_WINDOW && document.hasFocus();
      const { text, ignored } = await transcribeAudio(blob, 'utterance.webm', trusted ? { trusted: '1' } : {});
      if (ignored) {
        say({ role: 'system', text: 'Je n’ai pas reconnu ta voix. Clique sur la fenêtre de Griot puis parle, ou dis « oublie ma voix ».' });
        return resume();
      }
      await handleHeard(text || '');
    } catch (e) {
      orbBeat('errorAt');
      say({ role: 'system', text: `Didn't catch that: ${(e as Error).message}` });
      resume();
    }
  }, [go, handleHeard, orbBeat, resume, say, stopRecorder]);

  // ---------------------------------------------------------------- session
  const startMic = useCallback(async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      const ctx = ctxRef.current ?? new AudioContext();
      ctxRef.current = ctx;
      await ctx.resume().catch(() => undefined); // created suspended in some browsers
      const mic = ctx.createAnalyser();
      mic.fftSize = 1024;
      const src = ctx.createMediaStreamSource(stream);
      src.connect(mic);
      // Keep the last 20 s of raw mic audio, so the voice check gets exactly the
      // sentence the browser ears heard. ponytail: ScriptProcessor is deprecated but
      // needs no extra worklet file; AudioWorklet if browsers ever drop it.
      const tap = ctx.createScriptProcessor(4096, 1, 1);
      const mute = ctx.createGain();
      mute.gain.value = 0;
      const ring: Ring = {
        buf: new Float32Array(ctx.sampleRate * 20),
        pos: 0,
        rate: ctx.sampleRate,
        stop: () => (src.disconnect(), tap.disconnect()),
      };
      tap.onaudioprocess = (e) => {
        const x = e.inputBuffer.getChannelData(0);
        for (let i = 0; i < x.length; i++) ring.buf[(ring.pos + i) % ring.buf.length] = x[i];
        ring.pos += x.length;
      };
      src.connect(tap);
      tap.connect(mute);
      mute.connect(ctx.destination);
      pcmRef.current?.stop();
      pcmRef.current = ring;
      streamRef.current = stream;
      micAnalyserRef.current = mic;
      vadRef.current.floor = 0.01;
      if (phaseRef.current === 'idle') resume();
    } catch (e) {
      orbBeat('errorAt');
      say({ role: 'system', text: `Microphone unavailable: ${(e as Error).message}` });
    }
  }, [orbBeat, resume, say]);

  const stopMic = useCallback(() => {
    void stopRecorder();
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    pcmRef.current?.stop();
    pcmRef.current = null;
    micAnalyserRef.current = null;
    if (phaseRef.current === 'listening') go('idle');
  }, [go, stopRecorder]);

  const shutdown = useCallback(() => {
    interrupt();
    stopMic();
    void ctxRef.current?.close();
    ctxRef.current = null;
    outAnalyserRef.current = null;
    go('idle');
  }, [go, interrupt, stopMic]);

  /** Core / Space: start listening, stop listening, or interrupt a reply. */
  const onCore = useCallback(() => {
    const p = phaseRef.current;
    if (p === 'thinking' || p === 'speaking') {
      interrupt();
      resume();
    } else if (streamRef.current) stopMic();
    else void startMic();
  }, [interrupt, resume, startMic, stopMic]);

  const sendTyped = (e: React.FormEvent) => {
    e.preventDefault();
    const t = draft.trim();
    if (!t) return;
    setDraft('');
    interrupt();
    void stopRecorder();
    void respond(t);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement)?.closest('input, textarea, select');
      if (e.code === 'Space' && !typing) {
        e.preventDefault();
        onCore();
      } else if (e.key === 'Escape') {
        if (showSettings) setShowSettings(false);
        else if (actions) setActions(null);
        else if (!IN_WINDOW) {
          shutdown();
          navigate('/');
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [actions, navigate, onCore, showSettings, shutdown]);

  useEffect(() => () => shutdown(), [shutdown]);
  // The setup's sentences start with "Ultron": don't answer them.
  useEffect(() => {
    if (tour !== null) {
      interrupt();
      stopMic();
    }
  }, [tour, interrupt, stopMic]);

  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    const loadVoices = () => setVoices(speechSynthesis.getVoices());
    loadVoices();
    speechSynthesis.addEventListener('voiceschanged', loadVoices);
    return () => {
      clearInterval(id);
      speechSynthesis.removeEventListener('voiceschanged', loadVoices);
    };
  }, []);

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight });
  }, [log]);

  // ------------------------------------------------------- VAD + spectrum loop
  useEffect(() => {
    const canvas = canvasRef.current!;
    // The v3 neural orb needs WebGL2; without it (or if chosen in Settings) the classic web is drawn.
    const orb = settingsRef.current.orb === 'neural' ? NeuralOrb.create(canvas) : null;
    const g = orb ? null : canvas.getContext('2d');
    const buf = new Float32Array(1024);
    const mesh = orb ? null : makeMesh();
    const orbParams = new OrbParams();
    const orbDemo = new URLSearchParams(window.location.search).has('orbdemo'); // tour of every state
    let orbState: OrbState = 'idle';
    let orbSince = 0;
    let lastT = 0;
    let lastPhase = '';
    let raf = 0;

    const rms = (a: AnalyserNode | null) => {
      if (!a) return 0;
      a.getFloatTimeDomainData(buf);
      let s = 0;
      for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
      return Math.sqrt(s / buf.length);
    };

    const frame = (t: number) => {
      raf = requestAnimationFrame(frame);
      const p = phaseRef.current;
      const micLevel = rms(micAnalyserRef.current);

      if (p === 'listening' && recorderRef.current) {
        const v = vadRef.current;
        const thr = Math.max(THRESHOLDS[settingsRef.current.sensitivity - 1] ?? 0.018, v.floor * 3);
        if (!v.speech) v.floor = v.floor * 0.98 + Math.min(micLevel, 0.05) * 0.02;
        if (micLevel > thr) {
          v.belowSince = 0;
          if (!v.aboveSince) v.aboveSince = t;
          if (!v.speech && t - v.aboveSince > ONSET_MS) {
            v.speech = true;
            v.speechStart = t;
          }
        } else {
          v.aboveSince = 0;
          if (!v.belowSince) v.belowSince = t;
        }
        if (v.speech && ((v.belowSince && t - v.belowSince > settingsRef.current.pauseMs) || t - v.speechStart > MAX_UTTERANCE_MS)) {
          void finishUtterance();
        } else if (!v.speech && t - v.recStart > IDLE_RECORDER_RESET_MS) {
          void stopRecorder().then(() => phaseRef.current === 'listening' && startRecorder());
        }
      }

      // Browser voices expose no audio stream, so animate a synthetic level.
      const speakingLevel = outAnalyserRef.current && sourceRef.current
        ? rms(outAnalyserRef.current) * 4
        : 0.35 + 0.25 * Math.sin(t / 90) * Math.sin(t / 233);
      const target = p === 'speaking' ? speakingLevel : p === 'listening' ? micLevel * 6 : 0;
      levelRef.current += (Math.min(target, 1) - levelRef.current) * 0.25;
      const lvl = levelRef.current;

      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const size = canvas.clientWidth;
      if (canvas.width !== Math.round(size * dpr)) {
        canvas.width = canvas.height = Math.round(size * dpr);
      }

      if (orb && !orb.contextLost && lookRef.current !== 'humanoid') {
        const o = orbRef.current;
        const tour = orbDemo ? demoFrame(t / 1000) : null;
        const state = tour?.state ?? resolveOrbState({ phase: p, effort: o.effort, tools: o.tools, wakeAt: o.wakeAt, doneAt: o.doneAt, errorAt: o.errorAt, now: t });
        if (state !== orbState) {
          orbState = state;
          orbSince = t;
        }
        const dt = lastT ? (t - lastT) / 1000 : 0;
        lastT = t;
        orb.render({
          t: t / 1000,
          dt,
          params: orbParams.step(state, dt),
          stateAge: (t - orbSince) / 1000,
          amp: tour ? tour.amp : p === 'speaking' ? lvl : 0,
          listen: tour ? tour.listen : p === 'listening' ? lvl : 0,
          sinceWake: tour ? tour.sinceWake : (t - o.wakeAt) / 1000,
          sinceDone: tour ? tour.sinceDone : (t - o.doneAt) / 1000,
          accent: ACCENTS[settingsRef.current.accent].c,
        });
        return;
      }
      if (!g || !mesh) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, size, size);
      if (settingsRef.current.orb === 'soleil') {
        const ink = settingsRef.current.ambiance === 'nuit' ? '#f3e6cf' : '#5a4128';
        drawSun(g, size, t, p, lvl, ACCENTS[settingsRef.current.accent].c, ink);
        return;
      }
      const c = size / 2;
      const col = ACCENTS[settingsRef.current.accent].c;

      // Ultron's mind: synapses fire on each change of state, with the voice, and nonstop while thinking
      if (p !== lastPhase) {
        fire(mesh, p === 'thinking' ? 14 : p === 'idle' ? 2 : 8, 6);
        lastPhase = p;
      }
      const rate = p === 'thinking' ? 0.45 : p === 'idle' ? 0.012 : 0.03 + lvl * 0.9;
      if (Math.random() < rate) fire(mesh, 1 + Math.floor(lvl * 3), 4);
      drawSphere(g, mesh, c, size * 0.26, t, lvl, col);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      orb?.dispose();
    };
  }, [finishUtterance, startRecorder, stopRecorder, settings.orb]);

  // ------------------------------------------------------------------- view
  const accent = ACCENTS[settings.accent].c;
  const listening = !!streamRef.current && phase !== 'idle';
  const statusText = {
    idle: 'En veille',
    listening:
      settings.wakeWord && now.getTime() >= awakeUntil
        ? 'J’attends « Griot »'
        : settings.wakeWord
          ? `À l’écoute · suite ${Math.max(0, Math.ceil((awakeUntil - now.getTime()) / 1000))}s`
          : 'À l’écoute',
    thinking: 'Je réfléchis',
    speaking: 'Je parle',
  }[phase];

  const talk = log.filter((l) => l.role !== 'system');
  const hello = (() => {
    const h = now.getHours();
    const who = settings.callMe ? ` ${settings.callMe}` : '';
    return `${h < 5 || h >= 18 ? 'Bonsoir' : 'Bonjour'}${who}`;
  })();
  const ask = (q: string) => {
    interrupt();
    void stopRecorder();
    void respond(q);
  };

  return (
    <div
      className={`jv jv-${phase} jv-look-${look} jv-${settings.ambiance} jv-orb-${settings.orb} ${talk.length ? 'jv-chat' : 'jv-home'}`}
      style={{ '--acc': accent } as React.CSSProperties}
    >
      {look === 'humanoid' && (
        <div className="jv-humanoid" aria-hidden>
          <iframe ref={humanoidRef} src={`${humanoidOrigin}/sentinel/index.html`} title="Griot humanoïde" tabIndex={-1}
            // its own opaque origin: code it loads from the CDN can never call Ultron's API
            sandbox="allow-scripts" />
        </div>
      )}
      <style>{CSS}</style>
      <div className="jv-paper" aria-hidden />
      {/* Credit on every launch and in every screen recording */}
      <div className="jv-splash" aria-hidden>
        <div className="jv-mark">griot<i /></div>
        <div className="jv-url">OpenGriot · {REPO}</div>
      </div>

      <header className="jv-top">
        <a className="jv-mark jv-mark-sm" href={`https://${REPO}`} target="_blank" rel="noopener noreferrer" title={`OpenGriot · ${REPO}`}>
          griot<i />
        </a>
        <div className="jv-chips" aria-label="État du système">
          <span className="jv-chip" title="Cerveau">{settings.model === 'ultron-free' ? 'Cloud' : 'Local'}</span>
          <span className="jv-chip" title="Oreilles">{settings.ears === 'browser' ? settings.lang : 'Whisper'}</span>
          <span className="jv-chip jv-chip-time" aria-label="Heure">
            {now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}
          </span>
        </div>
        <div className="jv-top-right">
          <button className="jv-icon" onClick={openActions} aria-label="Journal" title="Tout ce que Griot a fait">
            <History size={18} />
          </button>
          <button className="jv-icon" onClick={() => setShowSettings(true)} aria-label="Réglages" title="Réglages">
            <Settings2 size={18} />
          </button>
          {!IN_WINDOW && (
            <button
              className="jv-icon"
              onClick={() => {
                shutdown();
                navigate('/');
              }}
              aria-label="Quitter le mode vocal (Échap)"
              title="Quitter"
            >
              <X size={18} />
            </button>
          )}
        </div>
      </header>

      <main className="jv-stage">
        <section className="jv-hero">
          <button className="jv-core" onClick={onCore} aria-label={phase === 'idle' ? 'Écouter' : phase === 'listening' ? 'Arrêter d’écouter' : 'Interrompre'}>
            <span className="jv-halo" aria-hidden />
            <span className="jv-disc" aria-hidden>
              {/* remounted when the orb style changes: a canvas keeps its first context type */}
              <canvas key={settings.orb} ref={canvasRef} className="jv-canvas" />
            </span>
            <svg viewBox="0 0 400 400" className="jv-rings" aria-hidden>
              <g className="r1"><circle cx="200" cy="200" r="196" strokeWidth="1.5" strokeDasharray="2 10" /></g>
              <g className="r2"><circle cx="200" cy="200" r="186" strokeWidth="2.5" strokeDasharray="120 60 8 60" /></g>
              <g className="jv-spin"><circle cx="200" cy="200" r="186" strokeWidth="3" strokeDasharray="60 1100" /></g>
            </svg>
          </button>
          <div className="jv-status" role="status">
            <span className="jv-dot" />
            {statusText}
          </div>
          <p className="jv-live" aria-live="polite">{heardLive && `« ${heardLive} »`}</p>
          {!talk.length && (
            <div className="jv-welcome">
              <h1>{hello}.</h1>
              <p>
                Dis <b>« Griot »</b> ou touche le cercle, puis parle.
                <br />
                Tu peux aussi écrire en bas.
              </p>
              <div className="jv-suggest">
                {['Quelle heure est-il ?', 'Quel temps fait-il aujourd’hui ?', 'Raconte-moi une histoire courte', 'Qu’est-ce que tu sais faire ?'].map((q) => (
                  <button key={q} onClick={() => ask(q)}>{q}</button>
                ))}
              </div>
            </div>
          )}
        </section>

        {talk.length > 0 && (
          <section ref={logRef} className="jv-thread" aria-label="Conversation" aria-live="polite">
            {talk.map((l, i) => (
              <div key={i} className={`jv-msg jv-${l.role}`}>
                <span className="jv-who">{l.role === 'user' ? 'Toi' : 'Griot'}</span>
                <p>{l.text || <span className="jv-dots" aria-label="Je réfléchis">• • •</span>}</p>
              </div>
            ))}
          </section>
        )}
        {!talk.length && <div ref={logRef} hidden />}

        {bounty.active && (
          <aside className="jv-card jv-bounty" aria-label="Bug bounty">
            <h2>Bug bounty · {bounty.active}</h2>
            <div className="jv-sev-row">
              {(['critical', 'high', 'medium', 'low', 'info'] as const)
                .filter((s) => bounty.counts?.[s])
                .map((s) => (
                  <span key={s} className={`jv-sev jv-sev-${s}`}>{bounty.counts![s]} {s}</span>
                ))}
              {!bounty.findings?.length && <span className="jv-hint">Rien trouvé pour l’instant</span>}
            </div>
            <ul className="jv-finds">
              {(bounty.findings ?? []).slice(0, 8).map((f, i) => (
                <li key={i} className="jv-find">
                  <span className={`jv-sev-dot jv-sev-${f.severity}`} aria-label={f.severity} />
                  <span className="jv-find-title">{f.title}</span>
                  <span className="jv-find-target">{f.target}</span>
                </li>
              ))}
            </ul>
          </aside>
        )}
      </main>

      <form className="jv-bar" onSubmit={sendTyped}>
        <button type="button" className={`jv-mic ${listening ? 'on' : ''}`} onClick={onCore} aria-label={listening ? 'Arrêter d’écouter' : 'Écouter'}>
          {phase === 'speaking' || phase === 'thinking' ? <Square size={18} /> : listening ? <Mic size={20} /> : <MicOff size={20} />}
        </button>
        <label className="sr-only" htmlFor="jv-input">Message pour Griot</label>
        <input id="jv-input" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Écris à Griot…" autoComplete="off" />
        <button type="submit" className="jv-send" aria-label="Envoyer" disabled={!draft.trim()}>
          <Send size={18} />
        </button>
      </form>

      {actions && (
        <div className="jv-scrim" onClick={() => setActions(null)}>
          <aside className="jv-drawer jv-actions" role="dialog" aria-label="Journal" onClick={(e) => e.stopPropagation()}>
            <div className="jv-drawer-head">
              <h2>Journal</h2>
              <button className="jv-icon" onClick={() => setActions(null)} aria-label="Fermer le journal">
                <X size={18} />
              </button>
            </div>
            <p className="jv-hint">Chaque outil utilisé par Griot, du plus récent au plus ancien. Les secrets et codes sont masqués.</p>
            {actions.length === 0 && <p className="jv-hint">Rien pour l’instant.</p>}
            <ol>
              {actions.map((a, i) => (
                <li key={i}>
                  <div>
                    <b>{a.tool}</b>
                    <time>
                      {new Date(a.ts * 1000).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · {a.channel}
                    </time>
                  </div>
                  {a.args !== '{}' && <code>{a.args}</code>}
                  <span>{a.result}</span>
                </li>
              ))}
            </ol>
          </aside>
        </div>
      )}

      {showMcp && <GriotMcp onClose={() => setShowMcp(false)} />}
      {tour !== null && <UltronTour key={tour} start={tour} onClose={closeTour} />}
      {showSettings && (
        <div className="jv-scrim" onClick={() => setShowSettings(false)}>
          <aside className="jv-drawer" role="dialog" aria-label="Réglages de Griot" onClick={(e) => e.stopPropagation()}>
            <div className="jv-drawer-head">
              <h2>Réglages</h2>
              <button className="jv-icon" onClick={() => setShowSettings(false)} aria-label="Fermer les réglages">
                <X size={18} />
              </button>
            </div>

            <fieldset>
              <legend>Couleur</legend>
              <div className="jv-swatches">
                {(Object.keys(ACCENTS) as Accent[]).map((k) => (
                  <button
                    key={k}
                    className={settings.accent === k ? 'on' : ''}
                    style={{ '--sw': ACCENTS[k].c } as React.CSSProperties}
                    onClick={() => update({ accent: k })}
                    aria-label={ACCENTS[k].label}
                    aria-pressed={settings.accent === k}
                  />
                ))}
              </div>
            </fieldset>

            <label>
              Ambiance
              <select value={settings.ambiance} onChange={(e) => update({ ambiance: e.target.value as Settings['ambiance'] })}>
                <option value="jour">Jour (clair)</option>
                <option value="nuit">Nuit (sombre)</option>
              </select>
            </label>

            <label>
              Apparence
              <select value={look} onChange={(e) => setLook(e.target.value as Look)}>
                <option value="orb">Orbe</option>
                <option value="humanoid">Humanoïde (hologramme, plein écran)</option>
              </select>
            </label>

            <label>
              Cœur
              <select value={settings.orb} onChange={(e) => update({ orb: e.target.value as Settings['orb'] })}>
                <option value="soleil">Soleil Griot (sphère dorée, anneaux et repères)</option>
                <option value="neural">Orbe neuronal (nuage lumineux, réagit à chaque état)</option>
                <option value="classic">Toile classique (plus léger, sans WebGL)</option>
              </select>
            </label>

            <label>
              Cerveau
              <select value={settings.model} onChange={(e) => update({ model: e.target.value as Settings['model'] })}>
                <option value="ultron-free">Cloud d’abord (rapide, gratuit, secours local)</option>
                <option value="qwen3.5:2b">Local uniquement (privé, plus lent)</option>
              </select>
            </label>

            <label>
              Reconnaissance vocale
              <select value={settings.ears} onChange={(e) => update({ ears: e.target.value as Settings['ears'] })}>
                <option value="browser">Instantanée (navigateur ; le son passe par Apple/Google)</option>
                <option value="whisper">Privée (Whisper local, 2 à 4 s plus lent)</option>
              </select>
            </label>

            <label>
              Langue que tu parles
              <select value={settings.lang} onChange={(e) => update({ lang: e.target.value as Settings['lang'] })}>
                <option value="fr-FR">Français (France)</option>
                <option value="fr-BE">Français (Belgique)</option>
                <option value="fr-CA">Français (Canada)</option>
                <option value="en-GB">Anglais (Griot répond en anglais)</option>
                <option value="en-US">Anglais US (Griot répond en anglais)</option>
              </select>
            </label>

            <label>
              Moteur de voix
              <select value={settings.engine} onChange={(e) => update({ engine: e.target.value as Settings['engine'] })}>
                <option value="ultron">Griot (voix française naturelle)</option>
                <option value="browser">Instantanée (voix du navigateur)</option>
                <option value="kokoro">Kokoro (local, anglais, ~3 s par phrase)</option>
              </select>
            </label>

            {settings.engine === 'browser' ? (
              <label>
                Voix
                <select value={settings.browserVoice} onChange={(e) => update({ browserVoice: e.target.value })}>
                  <option value="">Auto (meilleure voix française)</option>
                  {voices
                    .filter((v) => /^(fr|en)/i.test(v.lang))
                    .map((v) => (
                      <option key={v.name} value={v.name}>
                        {v.name.replace(/^Microsoft /, '')} · {v.lang}
                      </option>
                    ))}
                </select>
              </label>
            ) : settings.engine === 'kokoro' && (
              <label>
                Voix
                <select value={settings.kokoroVoice} onChange={(e) => update({ kokoroVoice: e.target.value })}>
                  {KOKORO_VOICES.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
            )}

            <label>
              Vitesse de parole <output>{settings.rate.toFixed(2)}×</output>
              <input type="range" min="0.7" max="1.5" step="0.05" value={settings.rate} onChange={(e) => update({ rate: Number(e.target.value) })} />
            </label>

            <label>
              Réponses
              <select value={settings.replyStyle} onChange={(e) => update({ replyStyle: e.target.value as Settings['replyStyle'] })}>
                <option value="short">Courtes et directes</option>
                <option value="detailed">Détaillées</option>
              </select>
            </label>

            <label>
              Griot t’appelle
              <input value={settings.callMe} onChange={(e) => update({ callMe: e.target.value })} placeholder="ton prénom (facultatif)" />
            </label>

            <label>
              Créé par (reste sur ce Mac)
              <input value={settings.creator} onChange={(e) => update({ creator: e.target.value })} placeholder="Ton nom" />
            </label>

            <label>
              Pause avant que Griot réponde <output>{(settings.pauseMs / 1000).toFixed(1)} s</output>
              <input type="range" min="800" max="3000" step="100" value={settings.pauseMs} onChange={(e) => update({ pauseMs: Number(e.target.value) })} />
            </label>

            <label className="jv-check">
              <input type="checkbox" checked={settings.bargeIn} onChange={(e) => update({ bargeIn: e.target.checked })} />
              Couper Griot en parlant par-dessus (mieux avec un casque)
            </label>

            <label>
              Sensibilité du micro <output>{['Pièce bruyante', 'Basse', 'Normale', 'Haute', 'Pièce calme'][settings.sensitivity - 1]}</output>
              <input type="range" min="1" max="5" step="1" value={settings.sensitivity} onChange={(e) => update({ sensitivity: Number(e.target.value) })} />
            </label>

            <label className="jv-check">
              <input type="checkbox" checked={settings.wakeWord} onChange={(e) => update({ wakeWord: e.target.checked })} />
              Dire « Griot » pour commencer (pas besoin pour les suites dans les 30 s)
            </label>

            <fieldset>
              <legend>Connecteurs (MCP)</legend>
              <button className="jv-reset" onClick={() => (setShowSettings(false), setShowMcp(true))}>
                Gérer les connecteurs
              </button>
            </fieldset>

            <fieldset>
              <legend>Ta voix</legend>
              <button className="jv-reset" onClick={() => (setShowSettings(false), setTour(VOICE))}>
                Enregistrer ma voix
              </button>
              <button
                className="jv-reset"
                onClick={() => {
                  // start fresh: delete the voiceprint, then record a new one
                  void fetch('/v1/ultron/voice', { method: 'DELETE', headers: authHeaders() })
                    .catch(() => undefined)
                    .then(() => (setShowSettings(false), setTour(VOICE)));
                }}
              >
                Effacer ma voix et recommencer
              </button>
            </fieldset>
            <button className="jv-reset" onClick={() => (setShowSettings(false), setTour(0))}>
              Revoir la visite guidée
            </button>
            <button className="jv-reset" onClick={() => update(DEFAULTS)}>
              Réglages par défaut
            </button>
            <p className="jv-hint">
              OpenGriot dérive d’
              <a className="jv-credit" style={{ display: 'inline' }} href={`https://${UPSTREAM}`} target="_blank" rel="noopener noreferrer">
                Open Ultron
              </a>{' '}
              (Apache 2.0).
            </p>
          </aside>
        </div>
      )}
    </div>
  );
}

/* OpenGriot look: warm paper, one glowing "sun" to talk to, a chat thread. */
const CSS = `
.jv{--bg:#f6f0e6;--surface:#fffdf8;--ink:#2a2017;--muted:#857360;--line:rgba(60,40,20,.11);
  --acc-ink:color-mix(in srgb,var(--acc) 62%,#3a1f05);--acc-soft:color-mix(in srgb,var(--acc) 16%,#fffdf8);
  --shadow:0 1px 2px rgba(60,35,10,.06),0 8px 28px rgba(60,35,10,.08);
  --serif:"New York","Iowan Old Style",ui-serif,Georgia,serif;
  position:fixed;inset:0;display:flex;flex-direction:column;overflow:hidden;color:var(--ink);background:var(--bg);
  font:15px/1.55 -apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
.jv *{box-sizing:border-box}
.jv-paper{position:absolute;inset:0;pointer-events:none;
  background:
    radial-gradient(60vmax 45vmax at 50% 30%,color-mix(in srgb,var(--acc) 20%,transparent),transparent 70%),
    radial-gradient(40vmax 30vmax at 100% 100%,color-mix(in srgb,var(--acc) 8%,transparent),transparent 70%),
    repeating-radial-gradient(circle at 50% 30%,transparent 0 46px,rgba(120,80,30,.035) 46px 47px)}
.jv-mark{font:600 26px/1 var(--serif);letter-spacing:-.01em;color:var(--ink);text-decoration:none;display:inline-flex;align-items:flex-end}
.jv-mark i{display:inline-block;width:.26em;height:.26em;margin:0 0 .12em .08em;border-radius:50%;background:var(--acc);box-shadow:0 0 10px var(--acc)}
.jv-splash{position:fixed;inset:0;z-index:30;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:var(--bg);pointer-events:none;animation:jv-splash 2.2s ease forwards}
.jv-splash .jv-mark{font-size:64px}
.jv-url{font-size:12px;color:var(--muted);letter-spacing:.04em}
@keyframes jv-splash{0%,70%{opacity:1}100%{opacity:0;visibility:hidden}}
@media (prefers-reduced-motion:reduce){.jv-splash{display:none}}
.jv-top{position:relative;z-index:2;display:grid;grid-template-columns:1fr auto 1fr;align-items:center;padding:16px 22px}
.jv-chips{display:flex;gap:6px}
.jv-chip{padding:5px 11px;border-radius:999px;background:rgba(255,253,248,.7);border:1px solid var(--line);font-size:12px;color:var(--muted);backdrop-filter:blur(8px)}
.jv-chip-time{color:var(--ink);font-variant-numeric:tabular-nums}
.jv-top-right{display:flex;justify-content:flex-end;gap:8px}
.jv-icon{display:grid;place-items:center;width:40px;height:40px;border:1px solid var(--line);border-radius:50%;background:rgba(255,253,248,.75);color:var(--ink);cursor:pointer;transition:background .2s,transform .2s,box-shadow .2s;backdrop-filter:blur(8px)}
.jv-icon:hover:not(:disabled){background:var(--surface);box-shadow:var(--shadow);transform:translateY(-1px)}
.jv-icon:disabled{opacity:.4;cursor:default}
.jv button:focus-visible,.jv input:focus-visible,.jv select:focus-visible,.jv a:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
.jv-stage{position:relative;z-index:1;flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;width:100%;max-width:760px;margin:0 auto;padding:0 20px}
.jv-hero{display:flex;flex-direction:column;align-items:center;gap:14px;transition:all .5s cubic-bezier(.2,.8,.2,1)}
.jv-home .jv-hero{flex:1;justify-content:center;padding-bottom:4vh}
.jv-core{position:relative;width:min(38vh,62vw,340px);aspect-ratio:1;padding:0;border:0;border-radius:50%;background:none;cursor:pointer;transition:width .5s cubic-bezier(.2,.8,.2,1),transform .3s}
.jv-core:hover{transform:scale(1.02)}
.jv-core:active{transform:scale(.98)}
.jv-halo{position:absolute;inset:-18%;border-radius:50%;background:radial-gradient(circle,color-mix(in srgb,var(--acc) 38%,transparent) 0%,transparent 65%);opacity:.55;transition:opacity .4s;animation:jv-breathe 5s ease-in-out infinite}
.jv-listening .jv-halo,.jv-speaking .jv-halo{opacity:1}
.jv-disc{position:absolute;inset:7%;border-radius:50%;overflow:hidden;
  background:radial-gradient(circle at 50% 42%,#3a2410 0%,#1d1209 55%,#120b05 100%);
  box-shadow:0 20px 50px -12px rgba(80,40,0,.45),0 0 0 1px rgba(255,200,120,.12) inset,0 0 40px -10px color-mix(in srgb,var(--acc) 60%,transparent) inset}
.jv-canvas{position:absolute;inset:-8%;width:116%;height:116%}
.jv-rings{position:absolute;inset:0;width:100%;height:100%;fill:none;stroke:var(--acc-ink);overflow:visible;opacity:.45;transition:opacity .4s}
.jv-rings g{transform-origin:200px 200px;will-change:transform}
.jv-listening .jv-rings,.jv-thinking .jv-rings,.jv-speaking .jv-rings{opacity:.85}
.r1{animation:jv-rot 90s linear infinite}
.r2{animation:jv-rot 50s linear infinite reverse}
.jv-spin{opacity:0;transition:opacity .3s;stroke:var(--acc)}
.jv-thinking .jv-spin{opacity:1;animation:jv-rot 1.2s linear infinite}
.jv-status{display:inline-flex;align-items:center;gap:8px;padding:6px 14px;border-radius:999px;background:var(--surface);box-shadow:var(--shadow);font-size:13px;font-weight:600;color:var(--acc-ink)}
.jv-dot{width:8px;height:8px;border-radius:50%;background:var(--acc)}
.jv-idle .jv-dot{background:#c9b8a3}
.jv-listening .jv-dot,.jv-speaking .jv-dot{animation:jv-blink 1.1s ease-in-out infinite}
.jv-live{min-height:1.5em;max-width:min(560px,85vw);margin:0;text-align:center;font:italic 18px/1.4 var(--serif);color:var(--muted)}
.jv-welcome{display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center;animation:jv-rise .6s ease-out both}
.jv-welcome h1{margin:0;font:500 clamp(30px,4.6vw,44px)/1.1 var(--serif);letter-spacing:-.02em}
.jv-welcome p{margin:0;color:var(--muted);font-size:16px}
.jv-welcome b{color:var(--acc-ink)}
.jv-suggest{display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin-top:10px;max-width:620px}
.jv-suggest button{padding:9px 15px;border-radius:999px;border:1px solid var(--line);background:var(--surface);color:var(--ink);font:inherit;font-size:14px;cursor:pointer;box-shadow:0 1px 2px rgba(60,35,10,.05);transition:all .2s}
.jv-suggest button:hover{border-color:var(--acc);background:var(--acc-soft);transform:translateY(-1px)}
/* once we talk: the sun shrinks to the top, the conversation takes the room */
.jv-chat .jv-hero{flex-direction:row;gap:16px;width:100%;padding:4px 0 12px;border-bottom:1px solid var(--line)}
.jv-chat .jv-core{width:84px;flex:none}
.jv-chat .jv-halo{inset:-30%}
.jv-chat .jv-live{text-align:left;font-size:16px;flex:1}
.jv-thread{flex:1;min-height:0;width:100%;overflow-y:auto;display:flex;flex-direction:column;gap:14px;padding:20px 2px 24px;scrollbar-width:thin;scrollbar-color:var(--line) transparent;
  mask-image:linear-gradient(transparent 0,#000 18px,#000 calc(100% - 18px),transparent 100%)}
.jv-msg{display:flex;flex-direction:column;gap:3px;max-width:82%;animation:jv-rise .3s ease-out both}
.jv-msg p{margin:0;padding:11px 16px;border-radius:20px;font-size:16px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere}
.jv-who{font-size:11px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--muted);padding:0 8px}
.jv-user{align-self:flex-end;align-items:flex-end}
.jv-user p{background:var(--acc-soft);border:1px solid color-mix(in srgb,var(--acc) 28%,transparent);border-bottom-right-radius:6px}
.jv-ultron{align-self:flex-start}
.jv-ultron p{background:var(--surface);box-shadow:var(--shadow);border-bottom-left-radius:6px}
.jv-ultron .jv-who{color:var(--acc-ink)}
.jv-dots{letter-spacing:.2em;color:var(--muted);animation:jv-blink 1s ease-in-out infinite}
.jv-hint{margin:0;color:var(--muted);font-size:14px}
.jv-card{width:100%;margin:0 0 12px;padding:14px 16px;border-radius:18px;background:var(--surface);box-shadow:var(--shadow)}
.jv-card h2{margin:0 0 8px;font-size:13px;font-weight:600;color:var(--acc-ink)}
.jv-sev-row{display:flex;flex-wrap:wrap;gap:6px;margin:2px 0 10px}
.jv-sev{font-size:11px;font-weight:600;padding:3px 8px;border-radius:999px;background:color-mix(in srgb,currentColor 12%,transparent);white-space:nowrap}
.jv-finds{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px;max-height:160px;overflow-y:auto}
.jv-find{display:grid;grid-template-columns:10px 1fr auto;align-items:center;gap:8px;font-size:13px}
.jv-find-title{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.jv-find-target{color:var(--muted);font-size:12px;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.jv-sev-dot{width:9px;height:9px;border-radius:50%;background:currentColor}
.jv-sev-critical{color:#d92d20}
.jv-sev-high{color:#e8590c}
.jv-sev-medium{color:#c77700}
.jv-sev-low{color:#a68a00}
.jv-sev-info{color:#4b7f95}
.jv-bar{position:relative;z-index:2;display:flex;gap:8px;align-items:center;width:min(720px,calc(100% - 32px));margin:0 auto 22px;padding:7px;border-radius:999px;background:var(--surface);box-shadow:0 2px 4px rgba(60,35,10,.05),0 14px 40px rgba(60,35,10,.12);border:1px solid var(--line);transition:box-shadow .2s,border-color .2s}
.jv-bar:focus-within{border-color:color-mix(in srgb,var(--acc) 60%,transparent)}
.jv-bar input{flex:1;min-width:0;height:44px;padding:0 6px;border:0;background:transparent;color:var(--ink);font:16px/1 inherit}
.jv-bar input::placeholder{color:#b3a28f}
.jv-bar input:focus-visible{outline:none}
.jv-mic,.jv-send{display:grid;place-items:center;flex:none;width:46px;height:46px;border-radius:50%;border:0;cursor:pointer;transition:all .2s}
.jv-mic{background:var(--acc);color:#2a1605;box-shadow:0 4px 14px color-mix(in srgb,var(--acc) 45%,transparent)}
.jv-mic:hover{transform:scale(1.05)}
.jv-mic.on{animation:jv-pulse 1.6s ease-out infinite}
.jv-send{background:transparent;color:var(--acc-ink)}
.jv-send:disabled{color:#cdbfae;cursor:default}
.jv-send:hover:not(:disabled){background:var(--acc-soft)}
/* drawers and dialogs: light sheets */
.jv-scrim{position:fixed;inset:0;background:rgba(40,25,10,.22);backdrop-filter:blur(3px);display:flex;justify-content:flex-end;z-index:10;animation:jv-fade .2s ease-out}
.jv-drawer{width:min(400px,calc(100% - 24px));height:calc(100% - 24px);margin:12px;overflow-y:auto;display:flex;flex-direction:column;gap:16px;padding:20px 22px;border-radius:24px;background:var(--surface);box-shadow:0 30px 80px rgba(40,25,10,.25);animation:jv-slide .28s cubic-bezier(.2,.8,.2,1)}
.jv-drawer-head{display:flex;justify-content:space-between;align-items:center}
.jv-drawer h2{margin:0;font:500 24px/1.1 var(--serif);color:var(--ink)}
.jv-actions{width:min(520px,calc(100% - 24px))}
.jv-actions ol{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.jv-actions li{display:flex;flex-direction:column;gap:4px;padding:10px 12px;border-radius:14px;background:var(--bg);font-size:13px;line-height:1.45;color:var(--muted);overflow-wrap:anywhere}
.jv-actions li div{display:flex;justify-content:space-between;gap:8px}
.jv-actions b{color:var(--acc-ink);font-weight:600}
.jv-actions time{font-size:12px}
.jv-actions code{font:12px/1.4 ui-monospace,Menlo,monospace;color:var(--ink)}
.jv-drawer label,.jv-drawer fieldset{display:flex;flex-direction:column;gap:7px;margin:0;padding:0;border:0;font-size:13px;font-weight:500;color:var(--muted)}
.jv-drawer legend{margin-bottom:8px}
.jv-drawer output{float:right;color:var(--ink)}
.jv-drawer select,.jv-drawer label>input:not([type]),.jv-drawer label>input[type=password]{height:42px;padding:0 12px;border:1px solid var(--line);border-radius:12px;background:var(--bg);color:var(--ink);font-size:15px}
.jv-drawer input[type=range]{accent-color:var(--acc);height:26px}
.jv-drawer .jv-credit{color:var(--acc-ink)}
.jv-check{flex-direction:row!important;align-items:center;gap:12px!important;min-height:40px;color:var(--ink)!important;font-weight:400!important;font-size:14px!important}
.jv-check input{width:20px;height:20px;flex:none;accent-color:var(--acc)}
.jv-swatches{display:flex;flex-wrap:wrap;gap:10px}
.jv-swatches button{width:36px;height:36px;border-radius:50%;border:3px solid var(--surface);background:var(--sw);cursor:pointer;box-shadow:0 0 0 1px var(--line)}
.jv-swatches button.on{box-shadow:0 0 0 2px var(--ink)}
.jv-reset{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:42px;padding:0 16px;border:1px solid var(--line);border-radius:999px;background:var(--surface);color:var(--ink);font:inherit;font-size:14px;cursor:pointer;transition:all .2s}
.jv-reset:hover{border-color:var(--acc);background:var(--acc-soft)}
.jv-tour-scrim{justify-content:center;align-items:center;z-index:20}
.jv-tour{position:relative;display:flex;flex-direction:column;width:min(560px,calc(100% - 32px));max-height:calc(100% - 48px);overflow-y:auto;gap:12px;padding:28px 30px;border-radius:28px;background:var(--surface);box-shadow:0 30px 80px rgba(40,25,10,.25);font-size:15px;line-height:1.55;color:var(--ink);animation:jv-rise .3s ease-out}
.jv-tour h2{margin:0;font:500 30px/1.15 var(--serif);letter-spacing:-.01em;color:var(--ink)}
.jv-tour p,.jv-tour ul{margin:0;color:var(--muted)}
.jv-tour ul{padding-left:20px;display:flex;flex-direction:column;gap:6px}
.jv-tour b{color:var(--ink)}
.jv-tour kbd{padding:1px 7px;border:1px solid var(--line);border-bottom-width:2px;border-radius:6px;font:12px ui-monospace,Menlo,monospace;background:var(--bg)}
.jv-tour-dots{display:flex;gap:6px}
.jv-tour-dots span{width:22px;height:5px;border-radius:3px;background:var(--line)}
.jv-tour-dots .done{background:color-mix(in srgb,var(--acc) 45%,transparent)}
.jv-tour-dots .on{background:var(--acc);width:34px}
.jv-tour-count{color:var(--muted);font-size:12px}
.jv-tour-foot{display:flex;gap:10px;margin-top:10px}
.jv-tour-foot span{flex:1}
.jv-go{border-color:transparent!important;color:#2a1605!important;background:var(--acc)!important;font-weight:600!important}
.jv-go:hover{filter:brightness(1.05)}
.jv-go:disabled{opacity:.4;cursor:default}
.jv-skills{margin:0;display:flex;flex-direction:column;gap:10px}
.jv-skills div{display:grid;grid-template-columns:120px 1fr;gap:12px;padding-bottom:10px;border-bottom:1px solid var(--line)}
.jv-skills dt{color:var(--acc-ink);font-weight:600;font-size:13px}
.jv-skills dd{margin:0;color:var(--muted);font-size:14px;line-height:1.45}
.jv-skills small{display:block;margin-top:2px;color:var(--ink);font:italic 14px/1.4 var(--serif)}
.jv-voice{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:8px}
.jv-voice li{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:10px 12px;border:1px solid var(--line);border-radius:16px;background:var(--bg)}
.jv-voice li.next{border-color:color-mix(in srgb,var(--acc) 60%,transparent)}
.jv-voice li.rec{border-color:var(--acc);box-shadow:0 0 0 4px var(--acc-soft)}
.jv-voice li.ok .jv-icon{color:#2f9e44}
.jv-voice-line{flex:1;min-width:0;color:var(--ink);font:italic 16px/1.4 var(--serif)}
.jv-voice-rec{width:100%;color:var(--acc-ink);animation:jv-blink 1s infinite}
.jv-voice-actions{display:flex;flex-wrap:wrap;gap:10px}
.jv-voice-status{min-height:1.5em;color:var(--ink)!important}
.jv-orb-soleil .jv-disc{inset:0;background:none;box-shadow:none;overflow:visible}
.jv-orb-soleil .jv-canvas{inset:0;width:100%;height:100%}
.jv-orb-soleil .jv-rings,.jv-orb-soleil .jv-halo{display:none}
.jv-orb-soleil .jv-core{width:min(54vh,84vw,520px)}
.jv-orb-soleil.jv-home .jv-hero{gap:6px}
.jv-orb-soleil.jv-home .jv-core{margin:-3vh 0 -4vh}
.jv-orb-soleil.jv-chat .jv-core{width:120px;margin:-14px 0}
.jv-nuit{--bg:#0d0a07;--surface:#1a140d;--ink:#f6ecdc;--muted:#a8957c;--line:rgba(255,225,180,.1);
  --acc-ink:var(--acc);--acc-soft:color-mix(in srgb,var(--acc) 14%,#1a140d);--shadow:0 1px 2px rgba(0,0,0,.3),0 8px 28px rgba(0,0,0,.35)}
.jv-nuit .jv-paper{background:
    radial-gradient(55vmax 40vmax at 50% 32%,color-mix(in srgb,var(--acc) 16%,transparent),transparent 70%),
    repeating-radial-gradient(circle at 50% 32%,transparent 0 46px,rgba(255,200,130,.025) 46px 47px)}
.jv-nuit .jv-chip,.jv-nuit .jv-icon{background:rgba(26,20,13,.7)}
.jv-nuit .jv-bar input::placeholder{color:#7d6c58}
.jv-nuit .jv-send:disabled{color:#5c4d3c}
.jv-nuit .jv-scrim{background:rgba(0,0,0,.45)}
.jv-nuit .jv-idle .jv-dot,.jv-nuit.jv-idle .jv-dot{background:#6d5d4a}
.jv-mcp{width:min(480px,calc(100% - 24px))}
.jv-mcp-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
.jv-mcp-item{display:flex;flex-direction:column;gap:4px;padding:12px 14px;border-radius:16px;background:var(--bg);border:1px solid var(--line)}
.jv-mcp-row{display:flex;align-items:center;gap:10px}
.jv-mcp-row b{flex:1;font-size:15px}
.jv-mcp-del{width:34px;height:34px}
.jv-mcp-dot{width:9px;height:9px;border-radius:50%;background:#b9a892}
.jv-mcp-ok .jv-mcp-dot{background:#2f9e44;box-shadow:0 0 0 3px rgba(47,158,68,.18)}
.jv-mcp-err .jv-mcp-dot{background:#d9480f;box-shadow:0 0 0 3px rgba(217,72,15,.18)}
.jv-mcp-what{font:12px/1.4 ui-monospace,Menlo,monospace;color:var(--muted);overflow-wrap:anywhere}
.jv-mcp-state{font-size:13px;color:var(--ink)}
.jv-mcp-err .jv-mcp-state{color:#d9480f}
.jv-mcp-busy{margin:0;color:var(--acc-ink);font-weight:600;animation:jv-blink 1.2s ease-in-out infinite}
.jv-mcp-error{margin:0;padding:10px 12px;border-radius:12px;background:rgba(217,72,15,.1);color:#c2410c;font-size:14px}
.jv-mcp-form{gap:12px!important}
.jv-drawer textarea{padding:10px 12px;border:1px solid var(--line);border-radius:12px;background:var(--bg);color:var(--ink);font:13px/1.45 ui-monospace,Menlo,monospace;resize:vertical}
.jv-mcp-foot{font-size:12.5px}
.jv-humanoid{position:absolute;inset:0;z-index:0;pointer-events:none}
.jv-humanoid iframe{width:100%;height:100%;border:0;display:block}
.jv-look-humanoid{background:#120b05;--ink:#fff3e0;--muted:#c9ab84;--surface:#21160c;--bg:#170f07;--line:rgba(255,220,170,.12);--acc-soft:color-mix(in srgb,var(--acc) 18%,#21160c);--acc-ink:var(--acc)}
.jv-look-humanoid .jv-paper,.jv-look-humanoid .jv-core{display:none}
.jv-look-humanoid .jv-home .jv-hero{justify-content:flex-end}
.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
@keyframes jv-rot{to{transform:rotate(360deg)}}
@keyframes jv-blink{50%{opacity:.35}}
@keyframes jv-fade{from{opacity:0}}
@keyframes jv-slide{from{transform:translateX(40px);opacity:0}}
@keyframes jv-rise{from{transform:translateY(10px);opacity:0}}
@keyframes jv-breathe{50%{transform:scale(1.06)}}
@keyframes jv-pulse{0%{box-shadow:0 0 0 0 color-mix(in srgb,var(--acc) 55%,transparent)}100%{box-shadow:0 0 0 16px transparent}}
@media (max-width:720px){
  .jv-top{grid-template-columns:1fr auto;padding:12px 14px}
  .jv-chips{display:none}
  .jv-msg{max-width:92%}
  .jv-skills div{grid-template-columns:1fr;gap:2px}
}
@media (prefers-reduced-motion:reduce){
  .jv-rings g,.jv-dots,.jv-dot,.jv-halo,.jv-mic.on{animation:none!important}
  .jv-scrim,.jv-drawer,.jv-msg,.jv-welcome,.jv-tour{animation:none}
}
`;
