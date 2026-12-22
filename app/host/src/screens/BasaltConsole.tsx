import { useEffect, useState } from 'react';
import { Screen } from '../components/layout';
import { Btn } from '../components/ui';
import { api } from '../lib/client';
import { consoleAddress } from '../lib/basalt-console';
import { openExternal } from '../lib/open-external';
import { go } from '../lib/store';

interface State { problem: string | null; version: string | null; console?: string | null }

/** Basalt's own web console (stats, expert map, logs, Bench, its test chat), shown inside Cinder as Basalt ships it. */
export function BasaltConsoleScreen() {
    const [now, setNow] = useState<State | null>(null);
    useEffect(() => {
        let live = true;
        const read = () => void api.get<State>('/api/basalt').then(s => { if (live) setNow(s); }, () => undefined);
        read();
        const timer = setInterval(read, 3000);
        return () => { live = false; clearInterval(timer); };
    }, []);
    const url = consoleAddress(now?.console);
    const actions = url ? <Btn icon="link" onClick={() => void openExternal(url)}>Open in browser</Btn> : null;
    return <Screen title="Engine console" titleDetail={now?.version ? <span className="small muted">Basalt {now.version}</span> : null} actions={actions} bare>
      {url
        ? <iframe key={url} src={url} title="Basalt engine console" referrerPolicy="no-referrer" style={{ display: 'block', width: '100%', height: '100%', minHeight: 480, border: 0, background: 'var(--st-surface)' }}/>
        : <div className="wrap"><div className="stack stack--lg" style={{ paddingTop: 24 }}>
            {now?.problem
              ? <p className="small inline-error" role="alert">{now.problem}</p>
              : <p className="small" role="status">{now ? 'The Basalt engine is starting. Its console shows here as soon as it answers.' : 'Looking for the Basalt engine…'}</p>}
            <div><Btn onClick={() => go('models')}>Go to the Model page</Btn></div>
          </div></div>}
    </Screen>;
}
