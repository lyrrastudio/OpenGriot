import { useEffect, useRef, useState } from 'react';
import { Check, Mic, Square } from 'lucide-react';
import { authHeaders } from '../lib/api';

/** First-run tour of the Griot window (OpenGriot: French); step VOICE records the owner's voiceprint. */
export const VOICE = 4;
const MAX_MS = 10000;

type Clip = { blob: Blob; secs: number };
type Voice = { lines: string[]; enrolled: boolean } | null;

// What Griot can do, grouped, with something to say for each (matches its tools).
const SKILLS: Array<[string, string, string]> = [
  ['Au quotidien', 'Météo, recherche web, actus, rappels, ton agenda Google, un point du matin', '« Griot, rappelle-moi à 18 h d’appeler maman »'],
  ['Mails', 'Lit tes Gmail non lus et prépare des réponses ; rien ne part sans ton « oui »', '« Griot, j’ai des nouveaux mails ? »'],
  ['Ton Mac', 'Ouvre et ferme les apps et les sites, trouve et range les fichiers, musique et volume, luminosité, verrouillage, veille', '« Griot, ouvre Spotify et monte le son »'],
  ['Écran et navigateur', 'Lit ce qu’il y a sur ton écran, pilote un navigateur (ouvrir, cliquer, écrire, lire)', '« Griot, qu’est-ce qu’il y a sur mon écran ? »'],
  ['Mémoire', 'Retient ce que tu lui dis, s’en souvient ou l’oublie', '« Griot, retiens que j’habite à Lyon »'],
  ['Sécurité', 'Repérage bug bounty sur les programmes où tu es autorisé, avec un rapport', '« Griot, lance un bug bounty sur example.com »'],
  ['Ta voix', 'Ne répond qu’à ta voix une fois qu’il l’a apprise. Réinitialisable dans les Réglages', '« Griot, apprends ma voix » · « oublie ma voix »'],
];

export function UltronTour({ start, onClose }: { start: number; onClose: () => void }) {
  const [step, setStep] = useState(start);
  const [voice, setVoice] = useState<Voice>(null);
  useEffect(() => {
    fetch('/v1/ultron/voice', { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => d && setVoice(d))
      .catch(() => undefined);
  }, []);
  const steps = ['Bienvenue', 'Me parler', 'Ce que je sais faire', 'Ton écran', 'Ta voix', 'C’est prêt'];
  const last = step === steps.length - 1;
  // Skipping or finishing without a voiceprint still asks for one (it's what keeps
  // Ultron from obeying its own voice, videos and other people). "Later" on that step closes.
  const close = () => (voice && !voice.enrolled && step !== VOICE ? setStep(VOICE) : onClose());
  return (
    <div className="jv-scrim jv-tour-scrim">
      <section className="jv-panel jv-tour" role="dialog" aria-modal="true" aria-label={`Configuration : ${steps[step]}`}>
        <div className="jv-tour-dots" aria-hidden>
          {steps.map((s, i) => <span key={s} className={i === step ? 'on' : i < step ? 'done' : ''} />)}
        </div>
        <small className="jv-tour-count">Étape {step + 1} sur {steps.length} · {steps[step]}</small>
        {step === 0 && (
          <>
            <h2>Je suis Griot</h2>
            <p>Ton assistant sur ce Mac. Je réponds à tes questions, je pilote ton Mac, je lis tes mails, je pose des rappels et je surveille ton système, tout à la voix.</p>
            <p>Cette petite configuration te fait faire le tour et apprend ta voix, pour que je n’obéisse qu’à toi. Ça prend environ une minute.</p>
          </>
        )}
        {step === 1 && (
          <>
            <h2>Me parler</h2>
            <ul>
              <li>Commence par <b>« Griot »</b> (ça se dit « gri-o »), puis demande. Juste après ma réponse, continue simplement à parler.</li>
              <li>Appuie sur <kbd>Espace</kbd> ou clique sur l’orbe pour activer ou couper l’écoute.</li>
              <li>Parle par-dessus moi, ou dis <b>« stop »</b>, pour me couper.</li>
              <li>Tu préfères écrire ? Utilise la case en bas.</li>
              <li>Tout ce qui envoie, supprime, paie ou publie attend ton <b>« oui »</b>.</li>
            </ul>
          </>
        )}
        {step === 2 && (
          <>
            <h2>Ce que je sais faire</h2>
            <dl className="jv-skills">
              {SKILLS.map(([name, what, ex]) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>{what}<small>{ex}</small></dd>
                </div>
              ))}
            </dl>
          </>
        )}
        {step === 3 && (
          <>
            <h2>Ton écran</h2>
            <ul>
              <li><b>À gauche :</b> la conversation.</li>
              <li><b>À droite :</b> le système (cerveau, oreilles, voix) et ce que je fais.</li>
              <li>Clique sur le titre d’un panneau pour le replier.</li>
              <li><b>En haut à droite :</b> le journal de tout ce que j’ai fait, et les Réglages. Les Réglages permettent d’effacer ta voix et de revoir cette visite.</li>
            </ul>
          </>
        )}
        {step === VOICE && <VoiceSetup voice={voice} setVoice={setVoice} />}
        {last && (
          <>
            <h2>C’est prêt</h2>
            <p>Essaie de dire :</p>
            <ul>
              <li>« Griot, quel temps fait-il ? »</li>
              <li>« Griot, quelle heure est-il ? »</li>
              <li>« Griot, rappelle-moi dans dix minutes de m’étirer. »</li>
            </ul>
            <p>Appuie sur <kbd>Espace</kbd> pour que je t’écoute.</p>
          </>
        )}
        <footer className="jv-tour-foot">
          {!last && <button className="jv-reset" onClick={step === VOICE ? onClose : close}>{step === VOICE ? 'Plus tard' : 'Passer'}</button>}
          <span />
          {step > 0 && <button className="jv-reset" onClick={() => setStep(step - 1)}>Retour</button>}
          <button className="jv-reset jv-go" onClick={() => (last ? close() : setStep(step + 1))} autoFocus>
            {last ? 'Terminer' : 'Suivant'}
          </button>
        </footer>
      </section>
    </div>
  );
}

function VoiceSetup({ voice, setVoice }: { voice: Voice; setVoice: (v: Voice) => void }) {
  const lines = voice?.lines ?? [];
  const enrolled = !!voice?.enrolled;
  const setEnrolled = (e: boolean) => setVoice({ lines, enrolled: e });
  const [clips, setClips] = useState<(Clip | null)[]>([null, null, null]);
  const [rec, setRec] = useState<number | null>(null); // line being recorded
  const [secs, setSecs] = useState(0);
  const [status, setStatus] = useState('');
  const recRef = useRef<{ r: MediaRecorder; stream: MediaStream; t0: number; timer: number } | null>(null);

  useEffect(() => () => recRef.current?.stream.getTracks().forEach((t) => t.stop()), []);

  const stop = () => recRef.current?.r.state === 'recording' && recRef.current.r.stop();

  const record = async (i: number) => {
    if (rec !== null) return stop();
    setStatus('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const r = new MediaRecorder(stream);
      const parts: Blob[] = [];
      r.ondataavailable = (e) => e.data.size && parts.push(e.data);
      const t0 = performance.now();
      r.onstop = () => {
        clearInterval(recRef.current?.timer);
        stream.getTracks().forEach((t) => t.stop());
        const s = (performance.now() - t0) / 1000;
        recRef.current = null;
        setRec(null);
        if (s < 1.5) return setStatus('C’était trop court. Lance l’enregistrement, lis toute la phrase, puis arrête.');
        setClips((c) => c.map((x, j) => (j === i ? { blob: new Blob(parts, { type: r.mimeType }), secs: s } : x)));
      };
      r.start();
      const timer = window.setInterval(() => {
        const ms = performance.now() - t0;
        setSecs(ms / 1000);
        if (ms > MAX_MS) r.stop();
      }, 100);
      recRef.current = { r, stream, t0, timer };
      setSecs(0);
      setRec(i);
    } catch (e) {
      setStatus(`Micro indisponible : ${(e as Error).message}`);
    }
  };

  const save = async () => {
    const form = new FormData();
    clips.forEach((c, i) => c && form.append(`clip${i}`, c.blob, `clip${i}.webm`));
    setStatus('J’apprends ta voix…');
    try {
      const r = await fetch('/v1/ultron/voice', { method: 'POST', headers: authHeaders(), body: form });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail || `erreur ${r.status}`);
      setEnrolled(true);
      setClips([null, null, null]);
      setStatus('C’est fait. Désormais, je n’obéis qu’à ta voix.');
    } catch (e) {
      setStatus(`Impossible d’enregistrer : ${(e as Error).message}`);
    }
  };

  const forget = async () => {
    await fetch('/v1/ultron/voice', { method: 'DELETE', headers: authHeaders() }).catch(() => undefined);
    setEnrolled(false);
    setStatus('Oubliée. Je réponds à toutes les voix jusqu’au prochain enregistrement.');
  };

  const next = clips.findIndex((c) => !c);
  return (
    <>
      <h2>Ta voix</h2>
      <p>
        {enrolled
          ? 'Je connais déjà ta voix. Enregistre à nouveau pour la remplacer.'
          : 'Lis chaque phrase à voix haute, normalement. Ça me sert à te distinguer de ma propre voix, des vidéos et des autres personnes.'}
      </p>
      <ol className="jv-voice">
        {(lines.length ? lines : ['…', '…', '…']).map((line, i) => (
          <li key={i} className={rec === i ? 'rec' : clips[i] ? 'ok' : i === next ? 'next' : ''}>
            <span className="jv-voice-line">« {line} »</span>
            <button
              className="jv-icon"
              onClick={() => void record(i)}
              disabled={!lines.length || (rec !== null && rec !== i)}
              aria-label={rec === i ? 'Arrêter' : clips[i] ? 'Recommencer' : 'Enregistrer'}
            >
              {rec === i ? <Square size={16} /> : clips[i] ? <Check size={16} /> : <Mic size={16} />}
            </button>
            {rec === i && <small className="jv-voice-rec">● Enregistrement {secs.toFixed(1)} s · clique pour arrêter</small>}
          </li>
        ))}
      </ol>
      <div className="jv-voice-actions">
        <button className="jv-reset jv-go" onClick={() => void save()} disabled={next !== -1 || rec !== null}>
          Enregistrer comme ma voix
        </button>
        {enrolled && <button className="jv-reset" onClick={() => void forget()}>Effacer ma voix</button>}
      </div>
      <p className="jv-voice-status" role="status">{status}</p>
    </>
  );
}
