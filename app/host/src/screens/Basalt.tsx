import { useEffect, useState } from 'react';
import { DownloadRow } from '../components/DownloadsPanel';
import { Screen } from '../components/layout';
import { Bar, Btn, Dialog, Select } from '../components/ui';
import { api } from '../lib/client';
import { chosenRemote } from '../lib/composer-model';
import { bytesLabel, downloadAction, refreshDownloads, useDownloads } from '../lib/files';
import { go, selectRemoteModel, useStore } from '../lib/store';

interface Field { key: string; group: 'main' | 'memory' | 'advanced'; label: string; help: string; value: string; options: { value: string; label: string }[] }
interface Model {
    id: string; name: string; about: string; installed: boolean; size: number | null;
    /** Only for an installed model. */
    isDefault?: boolean; settings?: Field[]; recommended?: Record<string, string> | null; removable?: boolean; deletesFile?: boolean; state?: string; error?: string | null;
    /** Why this PC cannot run it. */
    blocked?: string | null;
    /** Its file is here, but Basalt does not use it (a cancelled or interrupted install). */
    onDisk?: boolean;
}
interface Pc { gpu: { name: string; used_mib: number | null; total_mib: number | null } | null; ram: { used_gib: number; total_gib: number } | null; diskFree: number | null; folder: string }
interface BasaltState { problem: string | null; version: string | null; console?: string | null; models: Model[]; pc?: Pc }
const WORDS: Record<string, string> = { starting: 'Starting…', ready: 'Not loaded. Loads with your next message.', loading: 'Loading…', loaded: 'Loaded on the graphics card', failed: 'Could not load', problem: 'Not running' };
const GROUPS = { main: 'Model', memory: 'Memory', advanced: 'Advanced' } as const;
const row = { display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' as const }, buttons = { display: 'flex', gap: 8, flexWrap: 'wrap' as const }, card = { padding: 20, display: 'grid', gap: 14 };
const grid = { display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', alignItems: 'start' };

function Meter({ label, used, total }: { label: string; used: number; total: number }) {
    return <div className="stack stack--sm"><div style={row}><span className="small">{label}</span><span className="small muted">{used.toFixed(1)} of {total.toFixed(0)} GB used</span></div><Bar value={used / total * 100} label={label}/></div>;
}

/** The settings of one model. Nothing is saved before Apply. */
function Settings({ model, disabled, onApply }: { model: Model; disabled: boolean; onApply: (values: Record<string, string>) => Promise<boolean> }) {
    const [draft, setDraft] = useState<Record<string, string>>({});
    const fields = model.settings ?? [];
    const changed = Object.fromEntries(fields.filter(f => draft[f.key] !== undefined && draft[f.key] !== f.value).map(f => [f.key, draft[f.key]]));
    const dirty = Object.keys(changed).length > 0;
    return <>
      {(Object.keys(GROUPS) as (keyof typeof GROUPS)[]).map(group => {
        const body = <div style={grid}>{fields.filter(f => f.group === group).map(f => <div className="stack stack--sm" key={f.key}><strong className="small">{f.label}</strong>
          <Select ariaLabel={`${f.label}, ${model.name}`} translateLabels={false} disabled={disabled} value={draft[f.key] ?? f.value} options={f.options} onChange={v => setDraft({ ...draft, [f.key]: v })}/>
          <p className="xs muted">{f.help}</p></div>)}</div>;
        return group === 'main' ? <div key={group}>{body}</div> : <details className="disclosure" key={group}><summary>{GROUPS[group]}</summary><div style={{ paddingTop: 12 }}>{body}</div></details>;
      })}
      <div style={buttons}>
        <Btn variant={dirty ? 'primary' : 'secondary'} disabled={disabled || !dirty} onClick={() => void onApply(changed).then(ok => { if (ok) setDraft({}); })}>Apply</Btn>
        {dirty ? <Btn disabled={disabled} onClick={() => setDraft({})}>Undo</Btn> : null}
        {model.recommended ? <Btn disabled={disabled} onClick={() => setDraft({ ...model.recommended })}>Recommended settings</Btn> : null}
      </div>
      {dirty ? <p className="xs muted">Apply restarts Basalt. The model then loads again with your next message.</p> : null}
    </>;
}

/** The Model page: the models Basalt has, load and unload, their settings, and the ones to download. */
export function BasaltScreen() {
    const [now, setNow] = useState<BasaltState | null>(null);
    const [pending, setPending] = useState('');
    const [error, setError] = useState<{ id: string; text: string } | null>(null);
    const [removing, setRemoving] = useState<Model | null>(null);
    const [path, setPath] = useState('');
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
    const use = async (id: string) => { const ok = await act(id, 'default'); if (ok) selectRemoteModel({ connectionId: 'basalt', modelId: id }); return ok; };
    // Loading a model also makes it the chat's model: otherwise the next message names the old one and Basalt switches back.
    const load = async (id: string, used: boolean) => { if (used || await use(id)) await act(id, 'load'); };
    const failure = (id: string) => error?.id === id ? <p className="small inline-error" role="alert">{error.text}</p> : null;
    const installed = now?.models.filter(m => m.installed) ?? [], more = now?.models.filter(m => !m.installed) ?? [], pc = now?.pc;
    return <Screen title="Model" actions={now?.console ? <Btn icon="gauge" onClick={() => go('console')}>Engine console</Btn> : null}><div className="stack stack--lg">
      {now?.problem ? <p className="small inline-error" role="alert">{now.problem}</p> : null}
      {installed.map(m => {
        const busy = pending === m.id, used = m.id === inChat && m.isDefault;
        return <section className="st-card" style={card} key={m.id} aria-label={m.name}>
          <div style={row}>
            <div><h2 className="h3">{m.name}</h2><p className="small muted">{[m.about, m.size ? bytesLabel(m.size) : ''].filter(Boolean).join(' · ')}</p>
              <p className="small" role="status">{busy ? 'Working…' : WORDS[m.state!] ?? m.state}</p></div>
            <div style={buttons}>
              {m.state === 'loaded' ? <Btn icon="stop" disabled={!!pending} onClick={() => void act(m.id, 'unload')}>Unload</Btn>
                : <Btn icon="play" disabled={!!pending || (streaming && !used) || !['ready', 'failed'].includes(m.state!)} onClick={() => void load(m.id, !!used)}>{m.state === 'loading' ? 'Loading…' : 'Load'}</Btn>}
              {used ? <Btn variant="primary" onClick={() => go('chat')}>Start chatting</Btn> : <Btn variant="primary" disabled={!!pending || streaming} onClick={() => void use(m.id)}>Use in chat</Btn>}
              {m.removable ? <Btn icon="trash" disabled={!!pending} onClick={() => setRemoving(m)}>{m.deletesFile ? 'Delete' : 'Remove'}</Btn> : null}
            </div>
          </div>
          {m.error ? <p className="small inline-error" role="alert">{m.error}</p> : null}
          {failure(m.id)}
          <Settings model={m} disabled={!!pending} onApply={values => act(m.id, 'settings', { values })}/>
        </section>;
      })}
      {pc ? <section className="st-card" style={card} aria-label="This PC"><h2 className="h3">This PC</h2>
        <div style={grid}>
          {pc.gpu?.total_mib && pc.gpu.used_mib !== null ? <Meter label={`${pc.gpu.name} memory`} used={pc.gpu.used_mib / 1024} total={pc.gpu.total_mib / 1024}/> : null}
          {pc.ram ? <Meter label="RAM" used={pc.ram.used_gib} total={pc.ram.total_gib}/> : null}
        </div>
        <p className="small muted">Models folder: {pc.folder}{pc.diskFree !== null ? ` · ${bytesLabel(pc.diskFree)} free` : ''}</p></section> : null}
      {more.length ? <h2 className="h3">Download</h2> : null}
      {more.map(m => {
        const item = downloads.items.find(i => i.id === m.id && i.state !== 'done');
        return <section className="st-card" style={card} key={m.id} aria-label={m.name}>
          {item ? <ul className="dl-rows"><DownloadRow item={item} busy={pending === m.id} onAction={a => void run(m.id, () => downloadAction(a, m.id))}/></ul> : <div style={row}>
            <div><strong>{m.name}</strong><p className="small muted">{m.about} {bytesLabel(m.size)}</p>{m.blocked ? <p className="small muted">{m.blocked}</p> : null}</div>
            <div style={buttons}>{m.blocked ? null : <Btn icon={m.onDisk ? 'plus' : 'download'} disabled={!!pending || downloads.active > 0} onClick={() => void act(m.id, 'download')}>{m.onDisk ? 'Add' : 'Download'}</Btn>}
              {m.onDisk ? <Btn icon="trash" disabled={!!pending} onClick={() => setRemoving(m)}>Delete file</Btn> : null}</div>
          </div>}
          {failure(m.id)}
        </section>;
      })}
      {now?.version ? <section className="st-card" style={card} aria-label="Use a file you have"><div><strong>Use a file you have</strong><p className="small muted">Paste the full path of a .basalt model file. It stays where it is.</p></div>
        <div style={{ ...buttons, flexWrap: 'nowrap' }}><input className="st-input" style={{ flex: 1 }} aria-label="Path of a .basalt file" placeholder="D:\Models\my-model.basalt" value={path} onChange={e => setPath(e.target.value)}/>
          <Btn icon="plus" disabled={!!pending || !path.trim()} onClick={() => void act(':file', 'file', { path }).then(ok => { if (ok) setPath(''); })}>Add</Btn></div>
        {failure(':file')}</section> : null}
      {now?.version ? <p className="xs muted">Basalt {now.version}</p> : null}
    </div>
    <Dialog open={!!removing} compact title={`${removing?.installed && !removing.deletesFile ? 'Remove' : 'Delete'} ${removing?.name ?? ''}?`} onClose={() => setRemoving(null)} actions={<><Btn onClick={() => setRemoving(null)}>Cancel</Btn><Btn variant="danger" onClick={() => { const m = removing!; setRemoving(null); void act(m.id, 'remove'); }}>{removing?.installed && !removing.deletesFile ? 'Remove' : 'Delete'}</Btn></>}>
      <p>{removing?.installed && !removing.deletesFile ? 'It leaves this list. The model file stays on your drive.' : `This frees ${bytesLabel(removing?.size)}. Your chats stay, and you can download the model again.`}</p></Dialog>
    </Screen>;
}
