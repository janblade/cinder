import { useEffect, useState } from 'react';
import { DownloadRow } from '../components/DownloadsPanel';
import { Screen } from '../components/layout';
import { Btn, Dialog, Select } from '../components/ui';
import { api } from '../lib/client';
import { chosenRemote } from '../lib/composer-model';
import { bytesLabel, downloadAction, refreshDownloads, useDownloads } from '../lib/files';
import { selectRemoteModel, useStore } from '../lib/store';

interface Model {
    id: string; name: string; about: string; installed: boolean; size: number | null;
    /** Only for an installed model. */
    isDefault?: boolean; context?: number; contexts?: number[]; removable?: boolean; state?: string; error?: string | null;
    /** Why this PC cannot run it. */
    blocked?: string | null;
    /** Its file is here, but Basalt does not use it (a cancelled or interrupted install). */
    onDisk?: boolean;
}
interface BasaltState { problem: string | null; version: string | null; models: Model[] }
const WORDS: Record<string, string> = { starting: 'Starting…', ready: 'Ready. Loads with your next message.', loading: 'Loading…', loaded: 'Loaded on the graphics card', failed: 'Could not load', problem: 'Not running' };
const contextLabel = (n: number) => n >= 1048576 ? `${n / 1048576}M tokens` : `${Math.round(n / 1024)}K tokens`;

/** The Model page: the models Basalt has, their context size, and the ones to download. */
export function BasaltScreen() {
    const [now, setNow] = useState<BasaltState | null>(null);
    const [picked, setPicked] = useState<Record<string, number>>({});
    const [pending, setPending] = useState('');
    const [error, setError] = useState<{ id: string; text: string } | null>(null);
    const [removing, setRemoving] = useState<Model | null>(null);
    const downloads = useDownloads();
    const streaming = useStore(s => s.streaming);
    const inChat = useStore(s => { const c = chosenRemote(s.providers, s.remoteModel); return c?.connection.builtIn ? c.model.id : null; });
    useEffect(() => {
        let live = true;
        const read = () => void api.get<BasaltState>('/api/basalt').then(s => { if (live) setNow(s); }, () => undefined);
        read();
        const timer = setInterval(read, 2000);
        return () => { live = false; clearInterval(timer); };
    }, []);
    async function run(id: string, work: () => Promise<unknown>) {
        setPending(id); setError(null);
        try { await work(); return true; }
        catch (e) { setError({ id, text: e instanceof Error ? e.message : String(e) }); return false; }
        finally { setPending(''); }
    }
    const act = (model: string, action: string, more: object = {}) => run(model, async () => { setNow(await api.post<BasaltState>('/api/basalt', { model, action, ...more })); await refreshDownloads(); });
    const use = async (id: string) => { if (await act(id, 'default')) selectRemoteModel({ connectionId: 'basalt', modelId: id }); };
    const failure = (id: string) => error?.id === id ? <p className="small inline-error" role="alert">{error.text}</p> : null;
    const installed = now?.models.filter(m => m.installed) ?? [], more = now?.models.filter(m => !m.installed) ?? [];
    const card = { padding: 20, display: 'grid', gap: 14 }, line = { display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' as const };
    return <Screen title="Model"><div className="stack stack--lg">
      {now?.problem ? <p className="small inline-error" role="alert">{now.problem}</p> : null}
      {installed.length ? <h2 className="h3">On this PC</h2> : null}
      {installed.map(m => {
        const context = picked[m.id] ?? m.context!, busy = pending === m.id;
        return <section className="st-card" style={card} key={m.id} aria-label={m.name}>
          <div style={line}>
            <div><strong>{m.name}</strong><p className="small muted">{[m.about, m.size ? bytesLabel(m.size) : ''].filter(Boolean).join(' · ')}</p>
              <p className="small muted" role="status">{busy ? 'Working…' : WORDS[m.state!] ?? m.state}</p></div>
            <div style={{ display: 'flex', gap: 8 }}>
              {m.id === inChat && m.isDefault ? <Btn disabled icon="check">In use</Btn> : <Btn variant="primary" disabled={!!pending || streaming} onClick={() => void use(m.id)}>Use</Btn>}
              {m.removable ? <Btn icon="trash" disabled={!!pending} onClick={() => setRemoving(m)}>Delete</Btn> : null}
            </div>
          </div>
          <div style={{ ...line, justifyContent: 'flex-start' }}><span className="small">Context size</span>
            <Select ariaLabel={`Context size of ${m.name}`} translateLabels={false} value={String(context)} disabled={!!pending} options={m.contexts!.map(n => ({ value: String(n), label: contextLabel(n) }))} onChange={v => setPicked({ ...picked, [m.id]: Number(v) })}/>
            {context !== m.context ? <Btn disabled={!!pending} onClick={() => void act(m.id, 'context', { context }).then(ok => { if (ok) setPicked({}); })}>Apply</Btn> : null}</div>
          {context !== m.context ? <p className="xs muted">A larger size remembers more of a chat and uses more graphics memory. Apply restarts Basalt.</p> : null}
          {m.error ? <p className="small inline-error">{m.error}</p> : null}
          {failure(m.id)}
        </section>;
      })}
      {more.length ? <h2 className="h3">Download</h2> : null}
      {more.map(m => {
        const row = downloads.items.find(i => i.id === m.id && i.state !== 'done');
        return <section className="st-card" style={card} key={m.id} aria-label={m.name}>
          {row ? <ul className="dl-rows"><DownloadRow item={row} busy={pending === m.id} onAction={a => void run(m.id, () => downloadAction(a, m.id))}/></ul> : <div style={line}>
            <div><strong>{m.name}</strong><p className="small muted">{m.about} {bytesLabel(m.size)}</p>{m.blocked ? <p className="small muted">{m.blocked}</p> : null}</div>
            <div style={{ display: 'flex', gap: 8 }}>{m.blocked ? null : <Btn icon={m.onDisk ? 'plus' : 'download'} disabled={!!pending || downloads.active > 0} onClick={() => void act(m.id, 'download')}>{m.onDisk ? 'Add' : 'Download'}</Btn>}
              {m.onDisk ? <Btn icon="trash" disabled={!!pending} onClick={() => setRemoving(m)}>Delete file</Btn> : null}</div>
          </div>}
          {failure(m.id)}
        </section>;
      })}
      {now?.version ? <p className="xs muted">Basalt {now.version}</p> : null}
    </div>
    <Dialog open={!!removing} compact title={`Delete ${removing?.name ?? ''}?`} onClose={() => setRemoving(null)} actions={<><Btn onClick={() => setRemoving(null)}>Cancel</Btn><Btn variant="danger" onClick={() => { const m = removing!; setRemoving(null); void act(m.id, 'remove'); }}>Delete</Btn></>}>
      <p>This frees {bytesLabel(removing?.size)}. Your chats stay, and you can download the model again.</p></Dialog>
    </Screen>;
}
