/** The Serving page's Phone box: the address and key for the Cinder app on a phone, as text and as a QR code to scan. */
import qrcode from 'qrcode-generator';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../lib/client';
import { tr } from '../lib/i18n';
import { CopyBtn } from './CopyBtn';

interface PhoneInfo { available: boolean; url: string | null; key: string | null; pairUrl: string | null }

/** The QR code as one path of black squares, so nothing is injected as markup and it scales to its box. */
function QrCode({ text, label }: { text: string; label: string }) {
    const cells = useMemo(() => {
        const qr = qrcode(0, 'M');
        qr.addData(text);
        qr.make();
        const size = qr.getModuleCount();
        let d = '';
        for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (qr.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
        return { size: size + 8, d };
    }, [text]);
    return <svg className="phone-pair__qr" role="img" aria-label={label} viewBox={`0 0 ${cells.size} ${cells.size}`} shapeRendering="crispEdges" width={200} height={200} style={{ background: '#fff', borderRadius: 8 }}><path d={cells.d} fill="#000"/></svg>;
}

export function PhonePair({ sharingActive, keySet, keyHint }: { sharingActive: boolean; keySet: boolean; keyHint: string | null }) {
    const [info, setInfo] = useState<PhoneInfo | null>(null);
    const [showKey, setShowKey] = useState(false);
    // Asked again when sharing, the key or the address changes; the key never travels with the page's other state.
    useEffect(() => {
        let cancelled = false;
        if (!sharingActive || !keySet) { setInfo(null); return; }
        api.get<PhoneInfo>('/api/serving/phone').then(value => { if (!cancelled) setInfo(value); }).catch(() => { if (!cancelled) setInfo(null); });
        return () => { cancelled = true; };
    }, [sharingActive, keySet, keyHint]);
    return <section className="st-card phone-pair" aria-label={"Phone"}>
        <div className="section-toolbar"><h2 className="h4">{"Phone"}</h2><span className="xs muted">{"Chat with your models from the Cinder app on Android"}</span></div>
        {info?.available && info.url && info.key && info.pairUrl ? <div className="row" style={{ gap: 24, alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <QrCode text={info.pairUrl} label={"QR code to pair the Cinder app"}/>
            <dl className="summary-list" style={{ flex: 1, minWidth: 260 }}>
                <div><dt>{tr("Address")}</dt><dd className="row"><code style={{ overflowWrap: 'anywhere' }}>{info.url}</code><CopyBtn text={info.url} label="Phone address" title="Copy phone address"/></dd></div>
                <div><dt>{tr("API key")}</dt><dd className="row"><code style={{ overflowWrap: 'anywhere' }}>{showKey ? info.key : '••••••••••••'}</code><button type="button" className="st-btn st-btn--secondary st-btn--sm" aria-pressed={showKey} onClick={() => setShowKey(v => !v)}>{tr(showKey ? 'Hide' : 'Show')}</button><CopyBtn text={info.key} label="API key" title="Copy API key"/></dd></div>
            </dl>
        </div> : <p className="small muted">{!sharingActive ? "Turn on \u201CShare on local network\u201D above, then scan the code with the Cinder app." : !keySet ? "Create an API key first: the phone needs one." : "Loading\u2026"}</p>}
        <p className="xs muted">{"Scan the code in the Cinder app, or type the address and key. Windows Firewall must allow Cinder on private networks, and the phone must be on the same network. The phone only chats: it cannot use the agent, your files or your tools."}</p>
    </section>;
}
