// Rot online play outside claude.ai: a small room on PeerJS (WebRTC).
// The first monke in a room becomes the hub; everyone else connects to it, and
// the hub relays presence and events. If the hub leaves, the others race to
// take over. Exposes the same calls the game uses from the claude.ai room.
(function () {
  const PREFIX = 'ripmonke-v1-';
  const clean = s => String(s || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32);
  window.makePeerRoom = function (roomName) {
    if (typeof Peer !== 'function') return null;
    const room = clean(roomName) || 'main';
    const OPTS = Object.assign({ debug: 0 }, window.__peerOpts || {});
    const HUB = PREFIX + room + '-hub';
    const myId = PREFIX + room + '-' + Math.random().toString(36).slice(2, 10);
    const peerCbs = [], conCbs = [], topicCbs = {};
    const known = new Map(); // id -> presence (others only)
    let me = null, hubPeer = null, conn = null, isHub = false, up = false, myPres = null, closed = false, fails = 0, signal = false;
    const hubClients = new Map(); // id -> {send, pres}

    const firePeers = (peers, left) => { for (const cb of peerCbs) try { cb({ peers, left }); } catch (e) { } };
    const setUp = v => { if (up === v) return; up = v; for (const c of conCbs) try { c.change(); } catch (e) { } };
    const gotPres = (id, d) => {
      if (id === myId) return;
      known.set(id, d);
      firePeers([{ peer: id, isMe: false, sameTab: false, kind: 'viewer', presence: d }], []);
    };
    const gotLeft = id => { if (!known.has(id)) return; known.delete(id); firePeers([], [{ peer: id }]); };
    const gotEvent = (id, topic, d) => { if (id === myId) return; for (const cb of topicCbs[topic] || []) try { cb({ peer: id, data: d, sameTab: false }); } catch (e) { } };
    const onClientMsg = m => {
      if (!m || typeof m !== 'object') return;
      if (m.t === 'p') gotPres(m.id, m.d);
      else if (m.t === 'e') gotEvent(m.id, m.topic, m.d);
      else if (m.t === 'left') gotLeft(m.id);
      else if (m.t === 'snap') for (const p of m.peers || []) gotPres(p.id, p.d);
    };

    // ---- hub side ----
    const hubBroadcast = (from, msg) => { for (const [id, c] of hubClients) if (id !== from) try { c.send(msg); } catch (e) { } };
    const hubFromClient = (id, m) => {
      if (!m || typeof m !== 'object') return;
      const c = hubClients.get(id); if (!c) return;
      c.seen = Date.now();
      if (m.t === 'p') { c.pres = m.d; hubBroadcast(id, { t: 'p', id, d: m.d }); }
      else if (m.t === 'e' && typeof m.topic === 'string') hubBroadcast(id, { t: 'e', id, topic: m.topic, d: m.d });
    };
    const hubAdd = (id, send, dc) => {
      const snap = []; for (const [cid, c] of hubClients) if (c.pres) snap.push({ id: cid, d: c.pres });
      hubClients.set(id, { send, pres: null, dc, seen: Date.now() });
      try { send({ t: 'snap', peers: snap }); } catch (e) { }
    };
    const hubDrop = id => { if (!hubClients.delete(id)) return; hubBroadcast(id, { t: 'left', id }); };

    // ---- my link to the hub (local when I am the hub) ----
    const sendUp = msg => {
      if (isHub) hubFromClient(myId, msg);
      else if (conn && conn.open) try { conn.send(msg); } catch (e) { }
    };
    const resend = () => { if (myPres) sendUp({ t: 'p', d: myPres }); };

    const becomeHub = () => {
      isHub = true;
      for (const id of [...known.keys()]) gotLeft(id); // they will re-announce to the new hub
      hubAdd(myId, onClientMsg);
      hubPeer.on('connection', c => {
        const id = c.metadata && typeof c.metadata.id === 'string' ? c.metadata.id : c.peer;
        c.on('open', () => hubAdd(id, m => c.send(m), c));
        c.on('data', m => hubFromClient(id, m));
        c.on('close', () => hubDrop(id));
        c.on('error', () => hubDrop(id));
      });
      setUp(true); resend();
    };
    const connectToHub = () => {
      if (closed || !me || me.destroyed) return;
      if (me.disconnected) try { me.reconnect(); } catch (e) { }
      const c = me.connect(HUB, { reliable: true, serialization: 'json', metadata: { id: myId } });
      conn = c;
      let opened = false;
      const t = setTimeout(() => { if (!opened) { fails++; setUp(false); try { c.close(); } catch (e) { } retry(); } }, 8000);
      c.on('open', () => { opened = true; fails = 0; lastRx = Date.now(); clearTimeout(t); for (const id of [...known.keys()]) gotLeft(id); setUp(true); resend(); });
      c.on('data', m => { lastRx = Date.now(); onClientMsg(m); });
      const lost = () => { clearTimeout(t); if (conn !== c) return; conn = null; setUp(false); for (const id of [...known.keys()]) gotLeft(id); retry(); };
      c.on('close', lost); c.on('error', lost); c.__lost = lost;
    };
    let lastRx = 0;
    setInterval(() => {
      const now = Date.now();
      if (isHub) {
        for (const [id, c] of [...hubClients]) {
          if (id === myId) continue;
          if (now - c.seen > 7000) { try { c.dc && c.dc.close(); } catch (e) { } hubDrop(id); }
          else try { c.send({ t: 'ping' }); } catch (e) { }
        }
      } else if (conn && conn.open) {
        if (now - lastRx > 7000) { const c = conn, l = c.__lost; try { c.close(); } catch (e) { } if (l) l(); }
        else try { conn.send({ t: 'ping' }); } catch (e) { }
      }
    }, 2000);
    let retrying = false;
    const retry = () => { if (retrying || closed) return; retrying = true; setTimeout(() => { retrying = false; claim(); }, 500 + Math.random() * 1500); };
    // try to take the hub id; if someone has it, join them
    const claim = () => {
      if (closed) return;
      if (hubPeer && !hubPeer.destroyed) try { hubPeer.destroy(); } catch (e) { }
      const hp = new Peer(HUB, OPTS);
      hubPeer = hp;
      hp.on('open', () => { if (hubPeer === hp) { fails = 0; becomeHub(); } });
      hp.on('error', err => {
        if (hubPeer !== hp) return;
        if (isHub) return; // a later error on a working hub; 'disconnected' handles reconnects
        try { hp.destroy(); } catch (e) { }
        hubPeer = null;
        if (err && err.type === 'unavailable-id') connectToHub(); else retry();
      });
      hp.on('disconnected', () => { if (isHub && !hp.destroyed) try { hp.reconnect(); } catch (e) { } });
    };

    me = new Peer(myId, OPTS);
    me.on('open', () => { signal = true; setUp(up); firePeers([{ peer: myId, isMe: true, sameTab: true, kind: 'viewer', presence: null }], []); claim(); });
    me.on('disconnected', () => { if (!me.destroyed) try { me.reconnect(); } catch (e) { } });
    me.on('error', err => { if (err && (err.type === 'peer-unavailable')) { /* hub vanished; conn timeout retries */ } });
    window.addEventListener('pagehide', () => { closed = true; try { hubPeer && hubPeer.destroy(); } catch (e) { } try { me.destroy(); } catch (e) { } });

    return {
      name: room,
      presence(d) { myPres = d; sendUp({ t: 'p', d }); return Promise.resolve(); },
      emit(topic, d) { sendUp({ t: 'e', topic, d }); return Promise.resolve(); },
      on(topic, cb) { (topicCbs[topic] = topicCbs[topic] || []).push(cb); },
      onPeers(cb) { peerCbs.push(cb); },
      onConnection(change, close) { conCbs.push({ change, close }); },
      connected() { return up; },
      // why we are not online yet: 'server' (no link to the PeerJS server), 'host' (someone hosts the room but we cannot reach them), 'joining'
      status() { return up ? 'online' : !signal ? 'server' : fails >= 2 ? 'host' : 'joining'; },
    };
  };
})();
