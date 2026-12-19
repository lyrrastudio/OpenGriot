import { useEffect, useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { authHeaders } from '../lib/api';

/** OpenGriot: MCP connectors (~/.openjarvis/griot-mcp.json), in Claude Desktop's format. */

type ServerCfg = {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  token?: string;
  enabled?: boolean;
  ask?: boolean;
};
type Config = { mcpServers: Record<string, ServerCfg> };
type Status = { name: string; enabled: boolean; connected: boolean; tools: string[]; error: string };

const EXAMPLE = `{
  "mcpServers": {
    "fichiers": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "~/Documents"]
    }
  }
}`;

/** "npx -y pkg ~/Docs" -> ["npx", "-y", "pkg", "~/Docs"], keeping "quoted parts" together. */
function splitCommand(line: string): string[] {
  return (line.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((s) => s.replace(/^["']|["']$/g, ''));
}

function parseEnv(text: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) env[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return env;
}

export function GriotMcp({ onClose }: { onClose: () => void }) {
  const [config, setConfig] = useState<Config>({ mcpServers: {} });
  const [status, setStatus] = useState<Status[]>([]);
  const [busy, setBusy] = useState('Chargement…');
  const [error, setError] = useState('');
  const [adding, setAdding] = useState<'' | 'form' | 'json'>('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'commande' | 'url'>('commande');
  const [line, setLine] = useState('');
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [envText, setEnvText] = useState('');
  const [json, setJson] = useState('');

  const apply = (d: { config: Config; servers: Status[] }) => {
    setConfig(d.config);
    setStatus(d.servers);
  };

  useEffect(() => {
    fetch('/v1/ultron/mcp', { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`erreur ${r.status}`))))
      .then(apply)
      .catch((e) => setError(`Impossible de lire les connecteurs : ${(e as Error).message}`))
      .finally(() => setBusy(''));
  }, []);

  const save = async (next: Config) => {
    setBusy('Connexion aux connecteurs…');
    setError('');
    try {
      const r = await fetch('/v1/ultron/mcp', {
        method: 'PUT',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(next),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.detail || `erreur ${r.status}`);
      apply(d);
      return true;
    } catch (e) {
      setError(`Pas enregistré : ${(e as Error).message}`);
      return false;
    } finally {
      setBusy('');
    }
  };

  const patch = (key: string, change: Partial<ServerCfg> | null) => {
    const servers = { ...config.mcpServers };
    if (change === null) delete servers[key];
    else servers[key] = { ...servers[key], ...change };
    void save({ mcpServers: servers });
  };

  const add = async () => {
    setError('');
    let servers = { ...config.mcpServers };
    if (adding === 'json') {
      try {
        const d = JSON.parse(json);
        const found = d.mcpServers ?? d;
        if (typeof found !== 'object' || Array.isArray(found)) throw new Error('il faut un objet');
        // A single server pasted without its name: { "command": ... }
        servers = found.command || found.url ? { ...servers, [name.trim() || 'connecteur']: found } : { ...servers, ...found };
      } catch (e) {
        return setError(`Ce texte n’est pas une configuration valide : ${(e as Error).message}`);
      }
    } else {
      const n = name.trim();
      if (!n) return setError('Donne un nom au connecteur.');
      if (kind === 'url') {
        if (!/^https?:\/\//.test(url.trim())) return setError('L’adresse doit commencer par https://');
        servers[n] = { url: url.trim(), ...(token.trim() ? { token: token.trim() } : {}) };
      } else {
        const [command, ...args] = splitCommand(line.trim());
        if (!command) return setError('Écris la commande qui lance le connecteur.');
        const env = parseEnv(envText);
        servers[n] = { command, args, ...(Object.keys(env).length ? { env } : {}) };
      }
    }
    if (await save({ mcpServers: servers })) {
      setAdding('');
      setName('');
      setLine('');
      setUrl('');
      setToken('');
      setEnvText('');
      setJson('');
    }
  };

  const keys = Object.keys(config.mcpServers);
  return (
    <div className="jv-scrim" onClick={onClose}>
      <aside className="jv-drawer jv-mcp" role="dialog" aria-label="Connecteurs" onClick={(e) => e.stopPropagation()}>
        <div className="jv-drawer-head">
          <h2>Connecteurs</h2>
          <button className="jv-icon" onClick={onClose} aria-label="Fermer les connecteurs">
            <X size={18} />
          </button>
        </div>
        <p className="jv-hint">
          Les connecteurs MCP donnent de nouveaux outils à Griot (fichiers, notes, agenda, services en ligne…).
          Ensuite, il suffit de lui demander à la voix.
        </p>

        {busy && <p className="jv-mcp-busy" role="status">{busy}</p>}
        {error && <p className="jv-mcp-error" role="alert">{error}</p>}

        {!busy && !keys.length && <p className="jv-hint">Aucun connecteur pour l’instant.</p>}
        <ul className="jv-mcp-list">
          {keys.map((k) => {
            const cfg = config.mcpServers[k];
            const s = status.find((x) => x.name === k);
            const on = cfg.enabled !== false;
            const state = !on ? 'off' : s?.connected ? 'ok' : 'err';
            return (
              <li key={k} className={`jv-mcp-item jv-mcp-${state}`}>
                <div className="jv-mcp-row">
                  <span className="jv-mcp-dot" aria-hidden />
                  <b>{k}</b>
                  <button className="jv-icon jv-mcp-del" onClick={() => patch(k, null)} aria-label={`Supprimer ${k}`} title="Supprimer">
                    <Trash2 size={16} />
                  </button>
                </div>
                <small className="jv-mcp-what">{cfg.url ? cfg.url : [cfg.command, ...(cfg.args ?? [])].join(' ')}</small>
                <small className="jv-mcp-state">
                  {state === 'off'
                    ? 'Désactivé'
                    : state === 'ok'
                      ? `Connecté · ${s!.tools.length} outil${s!.tools.length > 1 ? 's' : ''}${s!.tools.length ? ` : ${s!.tools.slice(0, 6).join(', ')}${s!.tools.length > 6 ? '…' : ''}` : ''}`
                      : `Erreur : ${s?.error || 'pas encore connecté'}`}
                </small>
                <label className="jv-check">
                  <input type="checkbox" checked={on} onChange={(e) => patch(k, { enabled: e.target.checked })} disabled={!!busy} />
                  Activé
                </label>
                <label className="jv-check">
                  <input type="checkbox" checked={cfg.ask !== false} onChange={(e) => patch(k, { ask: e.target.checked })} disabled={!!busy} />
                  Me demander avant d’agir (conseillé)
                </label>
              </li>
            );
          })}
        </ul>

        {!adding && (
          <div className="jv-voice-actions">
            <button className="jv-reset jv-go" onClick={() => setAdding('form')} disabled={!!busy}>
             <Plus size={16} /> Ajouter un connecteur
            </button>
            <button className="jv-reset" onClick={() => setAdding('json')} disabled={!!busy}>
              Coller une configuration
            </button>
          </div>
        )}

        {adding === 'form' && (
          <fieldset className="jv-mcp-form">
            <legend>Nouveau connecteur</legend>
            <label>
              Nom
              <input value={name} onChange={(e) => setName(e.target.value)} placeholder="ex. fichiers" />
            </label>
            <label>
              Type
              <select value={kind} onChange={(e) => setKind(e.target.value as 'commande' | 'url')}>
                <option value="commande">Programme sur ce Mac (npx, uvx…)</option>
                <option value="url">Service en ligne (adresse https)</option>
              </select>
            </label>
            {kind === 'commande' ? (
              <>
                <label>
                  Commande
                  <input value={line} onChange={(e) => setLine(e.target.value)} placeholder="npx -y @modelcontextprotocol/server-filesystem ~/Documents" />
                </label>
                <label>
                  Clés (facultatif, une par ligne : NOM=valeur)
                  <textarea value={envText} onChange={(e) => setEnvText(e.target.value)} rows={3} placeholder="API_KEY=..." />
                </label>
              </>
            ) : (
              <>
                <label>
                  Adresse
                  <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://exemple.com/mcp" />
                </label>
                <label>
                  Jeton (facultatif)
                  <input value={token} onChange={(e) => setToken(e.target.value)} type="password" autoComplete="off" />
                </label>
              </>
            )}
            <div className="jv-voice-actions">
              <button className="jv-reset jv-go" onClick={() => void add()} disabled={!!busy}>Enregistrer</button>
              <button className="jv-reset" onClick={() => setAdding('')}>Annuler</button>
            </div>
          </fieldset>
        )}

        {adding === 'json' && (
          <fieldset className="jv-mcp-form">
            <legend>Coller une configuration</legend>
            <p className="jv-hint">Le bloc « mcpServers » donné dans la documentation du connecteur (même format que Claude Desktop).</p>
            <textarea value={json} onChange={(e) => setJson(e.target.value)} rows={9} placeholder={EXAMPLE} spellCheck={false} />
            <div className="jv-voice-actions">
              <button className="jv-reset jv-go" onClick={() => void add()} disabled={!!busy || !json.trim()}>Ajouter</button>
              <button className="jv-reset" onClick={() => setAdding('')}>Annuler</button>
            </div>
          </fieldset>
        )}

        <p className="jv-hint jv-mcp-foot">
          Les connecteurs « npx » ont besoin de Node.js (nodejs.org). Les connecteurs « uvx » marchent tels quels.
          Une action qui modifie quelque chose attend ton « oui » si la case « Me demander » est cochée.
        </p>
      </aside>
    </div>
  );
}
