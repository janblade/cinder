import { useEffect, useState } from 'react';
import { Screen } from '../components/layout';
import { Btn, Select } from '../components/ui';
import { api } from '../lib/client';

interface BasaltState { state: 'starting' | 'ready' | 'loading' | 'loaded' | 'problem'; problem: string | null; version: string | null; contexts: number[]; models: { id: string; context: number }[] }
const WORDS = { starting: 'Starting…', ready: 'Ready. The model loads with your next message.', loading: 'Loading the model…', loaded: 'Loaded on the graphics card', problem: 'Not running' };
const size = (n: number) => `${Math.round(n / 1024)}K`;

/** The Models page: what Basalt runs, and its context size. */
export function BasaltScreen() {
    const [now, setNow] = useState<BasaltState | null>(null);
    const [picked, setPicked] = useState<Record<string, number>>({});
    const [pending, setPending] = useState(false);
    const [error, setError] = useState('');
    useEffect(() => {
        let live = true;
        const read = () => void api.get<BasaltState>('/api/basalt').then(s => { if (live) setNow(s); }, () => undefined);
        read();
        const timer = setInterval(read, 2000);
        return () => { live = false; clearInterval(timer); };
    }, []);
    async function apply(model: string, context: number) {
        setPending(true); setError('');
        try {
            setNow(await api.post<BasaltState>('/api/basalt/context', { model, context }));
            setPicked({});
        } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
        finally { setPending(false); }
    }
    return <Screen title="Model"><div className="stack stack--lg">
      {now?.state === 'problem' ? <p className="small inline-error" role="alert">{now.problem}</p> : null}
      {now?.models.map(model => {
        const context = picked[model.id] ?? model.context;
        const sizes = [...new Set([...now.contexts, model.context])].sort((a, b) => a - b);
        return <section className="st-card stack stack--lg" style={{ padding: 24 }} key={model.id} aria-label={model.id}>
          <div><h2 className="h3">{model.id}</h2><p className="small muted" role="status">{pending ? 'Restarting Basalt…' : WORDS[now.state]}</p></div>
          <div className="stack stack--sm"><strong>Context size</strong>
            <Select ariaLabel="Context size" translateLabels={false} value={String(context)} disabled={pending} options={sizes.map(n => ({ value: String(n), label: `${size(n)} tokens` }))} onChange={v => setPicked({ ...picked, [model.id]: Number(v) })}/>
            <p className="small muted">How much of a chat the model can keep in mind. A larger size uses more graphics memory and can make answers slower.</p></div>
          <div><Btn variant="primary" disabled={pending || context === model.context} onClick={() => void apply(model.id, context)}>{pending ? 'Applying…' : 'Apply'}</Btn>
            <p className="xs muted" style={{ marginTop: 8 }}>Applying restarts Basalt. Your next message then loads the model again.</p></div>
          {error ? <p className="small inline-error" role="alert">{error}</p> : null}
        </section>;
      })}
      {now?.version ? <p className="xs muted">Basalt {now.version}</p> : null}
    </div></Screen>;
}
