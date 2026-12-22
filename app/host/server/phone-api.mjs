/**
 * The phone routes (/cinder/v1/*), served on the key-protected SHARE listener only (local-share.mjs), never on the app's own port.
 *
 *   GET  /cinder/v1/hello                 { app, version, models: [{ id, name, loaded }] }
 *   GET  /cinder/v1/chats                 [{ id, title, updatedAt, model }]  newest first
 *   GET  /cinder/v1/chats/:id             { id, title, model, messages: [{ role, text, reasoning?, images?, at }] }
 *   POST /cinder/v1/chats                 { model } -> { id }
 *   POST /cinder/v1/chats/:id/send        { message, model, thinking, images: [dataUrl] } -> text/event-stream
 *                                         events: start {requestId}, reasoning {text}, delta {text}, done {tokensOut, tps}, error {message}
 *   POST /cinder/v1/chats/:id/stop        -> { stopped }
 *
 * Rules (the phone is a chat window, nothing more):
 *  - The API key is REQUIRED here even where plain /v1 may run without one (no key set = 401), compared in constant time (serving.authorized).
 *  - A phone turn is a plain chat turn on the Basalt connection (runTurn with a remoteModel): no agent, no tools, no MCP, no files, no approvals, whatever
 *    the chat's stored mode or preferences say. Nothing from the request body or the stored chat can switch that on.
 *  - Chat ids are checked (letters, digits, _ and - only) before they reach the chat store's file names.
 *  - The messages are written into the same chat store the PC window uses, and the PC is told through the events hub ('chats'), so its list updates live.
 */
import { join } from 'node:path';
import { validChatId } from './chat-store.mjs';
import { InvalidJsonError } from './util.mjs';
import { createPhoneVideo, findFfmpeg } from './phone-video.mjs';

export const PHONE_PREFIX = '/cinder/v1/';
const PHONE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const THINKING = /^[A-Za-z]{2,12}$/;
const MESSAGE_MAX = 200_000;
const SEND_BODY_MAX = 12 * 1024 * 1024;   // the same limit as /api/chat/stream (pictures come as data URLs)
const SMALL_BODY_MAX = 64 * 1024;
const LIST_MAX = 200;
const phoneChatId = id => typeof id === 'string' && PHONE_ID.test(id) && validChatId(id);

const HINTS = {
  music: 'Answer with the music written as ABC notation (version 2.1) in ONE fenced block opened with ```abc, with the headers X:, T:, M:, L:, Q: and K:. You may use %%MIDI program for instruments and several voices with V:. Add a short description outside the block.',
  svg: 'Answer with ONE picture as a fenced block opened with ```svg that holds a complete <svg> element with a viewBox. No scripts, no external references. Add a short description outside the block.',
};

export function createPhoneApi({ dataDir = null, basaltDir = null, log = () => {}, env = process.env, chatStore, trackChatSave, hub, runTurn, basalt, authorized, hasKey, version, validateChatImages, readBody, json, error, uid, workspace = () => '' }) {
  /** chat id -> { controller }: one phone turn per chat at a time. */
  const turns = new Map();
  const tools = dataDir ? findFfmpeg({ env, basaltDir }) : null;
  const video = tools ? createPhoneVideo({ dir: join(dataDir, 'phone-video'), tools, env, log, json, error, readBody }) : null;
  const models = () => basalt.connection?.models ?? [];
  const connectionId = () => basalt.connection?.id ?? 'basalt';

  async function modelList() {
    let states = new Map();
    try { states = new Map((await basalt.state()).models.filter(m => m.installed).map(m => [m.id, m.state])); } catch { /* the list still names the models */ }
    return models().map(m => ({ id: m.id, name: m.name, loaded: states.get(m.id) === 'loaded' }));
  }
  /** The model a request names, else the first one; null when it names one Basalt does not have. */
  const pickModel = name => {
    const list = models();
    if (!list.length) return null;
    if (name === undefined || name === null || name === '') return list[0].id;
    return typeof name === 'string' && list.some(m => m.id === name) ? name : null;
  };
  const failureOf = e => e instanceof InvalidJsonError ? [400, 'The request must be JSON.']
    : /too large/i.test(String(e?.message)) ? [413, 'The request is too large.'] : null;
  async function body(req, limit) {
    try { const value = await readBody(req, limit); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
    catch (e) { const f = failureOf(e); if (f) throw Object.assign(new Error(f[1]), { status: f[0] }); throw e; }
  }
  const nowIso = () => new Date().toISOString();
  const readSession = async id => { const text = await chatStore.read(id); return text ? JSON.parse(text).session : null; };
  async function save(id, session) {
    const saved = await trackChatSave(() => chatStore.save(id, JSON.stringify(session)));
    hub.send('chats', { id, rev: saved.rev, from: 'cinder-phone' });
    return saved;
  }
  const textOf = m => typeof m?.content === 'string' ? m.content : '';
  const modelOfSession = s => typeof s?.preferences?.remoteModel?.modelId === 'string' ? s.preferences.remoteModel.modelId : '';

  function listChats() {
    const { chats } = chatStore.list();
    return chats.filter(c => phoneChatId(c.id) && !c.archived)
      .sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) || a.id.localeCompare(b.id))
      .slice(0, LIST_MAX)
      .map(c => ({ id: c.id, title: c.title || 'New chat', updatedAt: c.updatedAt ?? c.createdAt ?? null, model: c.model ?? '' }));
  }
  function viewOf(session) {
    const messages = (Array.isArray(session.messages) ? session.messages : [])
      .filter(m => (m?.role === 'user' || m?.role === 'assistant') && !m.local)
      .map(m => ({
        role: m.role, text: textOf(m),
        ...(typeof m.reasoning === 'string' && m.reasoning ? { reasoning: m.reasoning } : {}),
        ...(Array.isArray(m.phoneImages) && m.phoneImages.length ? { images: m.phoneImages.filter(u => typeof u === 'string') } : {}),
        at: typeof m.at === 'string' ? m.at : null,
      }));
    return { id: session.id, title: session.title ?? '', model: modelOfSession(session), messages };
  }

  async function send(req, res, id) {
    const b = await body(req, SEND_BODY_MAX);
    const text = typeof b.message === 'string' ? b.message.trim() : '';
    if (!text) return error(res, 400, 'message is required');
    if (text.length > MESSAGE_MAX) return error(res, 413, 'The message is too long.');
    const model = pickModel(b.model);
    if (!model) return error(res, 400, 'Unknown model.');
    const thinking = b.thinking === undefined ? 'medium' : (typeof b.thinking === 'string' && THINKING.test(b.thinking) ? b.thinking.toLowerCase() : null);
    if (!thinking) return error(res, 400, 'Unknown thinking level.');
    let images;
    try { images = validateChatImages(b.images === undefined ? undefined : (Array.isArray(b.images) ? b.images.map(u => ({ url: u })) : null)); }
    catch (e) { return error(res, 400, e.message); }
    if (b.images !== undefined && !Array.isArray(b.images)) return error(res, 400, 'images must be a list of data URLs.');
    const hint = b.hint === undefined || b.hint === null || b.hint === '' ? null : (typeof b.hint === 'string' && Object.hasOwn(HINTS, b.hint) ? b.hint : false);
    if (hint === false) return error(res, 400, 'Unknown hint.');
    if (turns.has(id)) return error(res, 409, 'This chat is already answering.');
    if (!chatStore.has(id)) return error(res, 404, 'No such chat.');
    let session;
    try { session = await readSession(id); } catch { return error(res, 500, 'The chat could not be read.'); }
    if (!session) return error(res, 404, 'No such chat.');

    // The history is plain text of the stored turns; a stored mode, tool record or helper row is never replayed to the model.
    const history = (Array.isArray(session.messages) ? session.messages : [])
      .filter(m => (m?.role === 'user' || m?.role === 'assistant') && !m.local && !m.error && textOf(m).trim())
      .map(m => ({ role: m.role, content: textOf(m) }));
    const stamp = nowIso();
    const userMessage = { id: uid('m'), role: 'user', content: text, at: stamp, ...(images.length ? { phoneImages: images.map(i => i.url) } : {}) };
    const first = !(Array.isArray(session.messages) && session.messages.length);
    try {
      await save(id, {
        ...session,
        ...(session.defaultTitle !== false && first ? { title: text.replace(/\s+/g, ' ').slice(0, 60), defaultTitle: false } : {}),
        updatedAt: stamp,
        messages: [...(session.messages ?? []), userMessage],
        preferences: { ...(session.preferences ?? {}), remoteModel: { connectionId: connectionId(), modelId: model } },
      });
    } catch (e) { return error(res, e?.status ?? 500, e?.message ?? 'The chat could not be saved.'); }

    const controller = new AbortController();
    turns.set(id, { controller });
    // A phone that goes away does NOT stop the turn: it runs to the end and the answer is saved; only /stop aborts.
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    const emit = (event, data) => { if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`); };
    const requestId = uid('phone');
    emit('start', { requestId });
    let content = '', reasoning = '', problem = null, finished = null, replyModel = '';
    try {
      await runTurn({
        message: hint ? `${text}\n\n[Instructions for this message]\n${HINTS[hint]}` : text, history, images, thinking, signal: controller.signal, client: 'Cinder phone',
        remoteModel: { connectionId: connectionId(), modelId: model },   // a plain model turn: this path has no tools, no MCP and no files
        onFrame: frame => {
          if (frame.type === 'delta' && typeof frame.text === 'string') { content += frame.text; emit('delta', { text: frame.text }); }
          else if (frame.type === 'reasoning' && typeof frame.text === 'string') { reasoning += frame.text; emit('reasoning', { text: frame.text }); }
          else if (frame.type === 'done') { finished = frame; emit('done', { tokensOut: frame.tokensOut ?? null, tps: frame.tps ?? null }); }
          else if (frame.type === 'error') { problem = String(frame.message ?? 'The model could not answer.'); }
          if (typeof frame.model === 'string') replyModel = frame.model;
        },
      });
    } catch (e) { problem = problem ?? String(e?.message ?? 'The model could not answer.'); }
    if (problem && !finished) emit('error', { message: controller.signal.aborted ? 'Stopped.' : problem });
    // The answer (or what was written before it stopped) goes into the chat as it stands NOW: the PC window may have saved in between.
    try {
      if (content || reasoning || problem) {
        const latest = (await readSession(id)) ?? session;
        const at = nowIso();
        const reply = {
          id: uid('m'), role: 'assistant', content, at, remoteModel: true, requestId, model: replyModel || model,
          ...(reasoning ? { reasoning } : {}),
          ...(finished ? { tokens: finished.tokensOut ?? undefined, tps: finished.tps ?? undefined, durationMs: finished.durationMs ?? undefined, usageSource: finished.usageSource } : {}),
          ...(problem && !finished ? { error: controller.signal.aborted ? 'Stopped.' : problem } : {}),
        };
        await save(id, {
          ...latest, updatedAt: at, messages: [...(latest.messages ?? []), reply],
          tokensIn: (latest.tokensIn ?? 0) + (Number(finished?.tokensIn) || 0), tokensOut: (latest.tokensOut ?? 0) + (Number(finished?.tokensOut) || 0),
        });
      }
    } catch { /* the user message is saved; the answer could not be (disk): the phone already has it from the stream */ }
    finally { turns.delete(id); if (!res.writableEnded) res.end(); }
    return undefined;
  }

  /** What the video routes need from the chat side: one model call, a way to note the request in a chat, the model list. */
  const videoContext = {
    pickModel,
    chatOk: async id => phoneChatId(id) && chatStore.has(id) && !turns.has(id),
    async plan({ message, model, signal }) {
      let out = '', failed = null;
      await runTurn({
        message, history: [], images: [], thinking: 'off', signal, client: 'Cinder phone video',
        remoteModel: { connectionId: connectionId(), modelId: model },
        onFrame: frame => { if (frame.type === 'delta' && typeof frame.text === 'string') out += frame.text; else if (frame.type === 'error') failed = frame.message; },
      });
      if (!out && failed) throw new Error(String(failed));
      return out;
    },
    async remember(id, request, summary) {
      try {
        const latest = await readSession(id);
        if (!latest) return;
        const at = nowIso();
        await save(id, { ...latest, updatedAt: at, messages: [...(latest.messages ?? []), { id: uid('m'), role: 'user', content: request, at }, { id: uid('m'), role: 'assistant', content: summary, at, remoteModel: true }] });
      } catch { /* the plan is still returned */ }
    },
  };

  /** Handles a request under /cinder/v1/. Called by the share listener only. */
  async function handle(req, res, path, method) {
    if (!hasKey() || !authorized(req)) return error(res, 401, 'Invalid API key');
    try {
      const rest = path.slice(PHONE_PREFIX.length);
      if (rest === 'hello' && method === 'GET') return json(res, 200, { app: 'cinder', version: version(), video: !!video, models: await modelList() });
      if (rest.startsWith('video/')) {
        if (!video) return error(res, 503, 'Video editing is not set up on this computer.');
        return await video.handle(req, res, rest.slice('video/'.length), method, new URL(req.url, 'http://localhost').searchParams, videoContext);
      }
      if (!basalt.connection) return error(res, 503, 'The Cinder engine is not available on this computer.');
      if (rest === 'chats' && method === 'GET') return json(res, 200, listChats());
      if (rest === 'chats' && method === 'POST') {
        const b = await body(req, SMALL_BODY_MAX);
        const model = pickModel(b.model);
        if (!model) return error(res, 400, 'Unknown model.');
        const id = uid('s'), at = nowIso();
        await save(id, {
          id, title: 'New conversation', defaultTitle: true, createdAt: at, updatedAt: at, messages: [], workspace: workspace(), tokensIn: 0, tokensOut: 0,
          preferences: { remoteModel: { connectionId: connectionId(), modelId: model }, agent: false, useTools: false, mode: 'chat' },
        });
        return json(res, 200, { id });
      }
      const m = /^chats\/([^/]+)(?:\/(send|stop))?$/.exec(rest);
      if (!m) return error(res, 404, 'Not found');
      let id;
      try { id = decodeURIComponent(m[1]); } catch { return error(res, 400, 'That is not a chat id.'); }
      if (!phoneChatId(id)) return error(res, 400, 'That is not a chat id.');
      if (!m[2] && method === 'GET') {
        const session = await readSession(id);
        return session ? json(res, 200, { ...viewOf(session), answering: turns.has(id) }) : error(res, 404, 'No such chat.');
      }
      if (m[2] === 'send' && method === 'POST') return await send(req, res, id);
      if (m[2] === 'stop' && method === 'POST') {
        const turn = turns.get(id);
        turn?.controller.abort();
        return json(res, 200, { stopped: !!turn });
      }
      return error(res, 405, 'Method not allowed.');
    } catch (e) {
      if (res.headersSent) { if (!res.writableEnded) res.end(); return undefined; }
      if (e?.status && e.status < 500) return error(res, e.status, e.message);
      return error(res, 500, 'Request failed');
    }
  }
  return { handle, activeTurns: () => turns.size, close: () => video?.close() };
}
