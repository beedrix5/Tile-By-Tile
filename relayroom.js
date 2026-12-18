// Rot online play through a public relay: every player connects out to an MQTT broker over a
// secure WebSocket on port 443 and talks on one topic per room. No player has to reach another
// player's network, so it works across different homes and most strict networks.
// Exposes the same calls the game uses from the claude.ai room and from peerroom.js.
(function () {
  const BROKER = 'wss://public.cloud.shiftr.io', USER = 'public', PASS = 'public';
  const TOPIC = 'rotmonke/v1/';
  const clean = s => String(s || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 32);
  const enc = new TextEncoder(), dec = new TextDecoder();

  // ---- a tiny MQTT 3.1.1 client: connect, subscribe, publish at QoS 0, ping ----
  const str = s => { const b = enc.encode(s); return [b.length >> 8, b.length & 255, ...b]; };
  const packet = (type, body) => {
    const len = []; let n = body.length;
    do { let d = n % 128; n = Math.floor(n / 128); if (n > 0) d |= 128; len.push(d); } while (n > 0);
    const out = new Uint8Array(1 + len.length + body.length); out[0] = type; out.set(len, 1); out.set(body, 1 + len.length); return out;
  };

  window.makeRelayRoom = function (roomName) {
    if (typeof WebSocket !== 'function') return null;
    const room = clean(roomName) || 'main', topic = TOPIC + room;
    const myId = 'm' + Math.random().toString(36).slice(2, 10);
    const peerCbs = [], conCbs = [], topicCbs = {};
    const known = new Map(); // id -> { pres, seen }
    let ws = null, up = false, tried = false, closed = false, myPres = null, presDirty = false, lastPresSent = 0, buf = new Uint8Array(0), pingT = null, backoff = 1000;

    const firePeers = (peers, left) => { for (const cb of peerCbs) try { cb({ peers, left }); } catch (e) { } };
    const setUp = v => { if (up === v) return; up = v; for (const c of conCbs) try { c.change(); } catch (e) { } };
    const gotPres = (id, d) => { const k = known.get(id); if (k) { k.pres = d; k.seen = Date.now(); } else known.set(id, { pres: d, seen: Date.now() }); firePeers([{ peer: id, isMe: false, sameTab: false, kind: 'viewer', presence: d }], []); };
    const gotLeft = id => { if (!known.delete(id)) return; firePeers([], [{ peer: id }]); };

    const send = bytes => { if (ws && ws.readyState === 1) try { ws.send(bytes); } catch (e) { } };
    const publish = obj => { if (!up) return; send(packet(0x30, [...str(topic), ...enc.encode(JSON.stringify(obj))])); };

    const onMsg = m => {
      if (!m || typeof m !== 'object' || typeof m.id !== 'string' || m.id === myId) return;
      if (m.t === 'p') gotPres(m.id, m.d);
      else if (m.t === 'hello') { const k = known.get(m.id); if (k) k.seen = Date.now(); presDirty = true; lastPresSent = 0; } // someone new: answer with where we are
      else if (m.t === 'e' && typeof m.topic === 'string') { const k = known.get(m.id); if (k) k.seen = Date.now(); for (const cb of topicCbs[m.topic] || []) try { cb({ peer: m.id, data: m.d, sameTab: false }); } catch (e) { } }
      else if (m.t === 'left') gotLeft(m.id);
    };
    const onPacket = (type, body) => {
      const kind = type >> 4;
      if (kind === 2) { // CONNACK
        if (body[1] !== 0) { try { ws.close(); } catch (e) { } return; }
        send(packet(0x82, [0, 1, ...str(topic), 0]));
        backoff = 1000; setUp(true);
        publish({ id: myId, t: 'hello' }); presDirty = true; lastPresSent = 0;
      } else if (kind === 3) { // PUBLISH
        const tl = (body[0] << 8) | body[1], qos = (type >> 1) & 3;
        const start = 2 + tl + (qos ? 2 : 0);
        try { onMsg(JSON.parse(dec.decode(body.subarray(start)))); } catch (e) { }
      }
    };
    const onData = chunk => {
      const nb = new Uint8Array(buf.length + chunk.length); nb.set(buf); nb.set(chunk, buf.length); buf = nb;
      for (;;) {
        if (buf.length < 2) return;
        let len = 0, mul = 1, i = 1, d;
        do { if (i >= buf.length) return; d = buf[i++]; len += (d & 127) * mul; mul *= 128; } while (d & 128);
        if (buf.length < i + len) return;
        onPacket(buf[0], buf.subarray(i, i + len)); buf = buf.slice(i + len);
      }
    };
    const connect = () => {
      if (closed) return;
      tried = false; buf = new Uint8Array(0);
      try { ws = new WebSocket(BROKER, 'mqtt'); } catch (e) { retry(); return; }
      ws.binaryType = 'arraybuffer';
      const s = ws;
      s.onopen = () => {
        tried = true;
        // clean session, user + password, and a last will so the room hears when we drop off
        const will = enc.encode(JSON.stringify({ id: myId, t: 'left' }));
        const body = [...str('MQTT'), 4, 0xC6, 0, 30, ...str(myId), ...str(topic), will.length >> 8, will.length & 255, ...will, ...str(USER), ...str(PASS)];
        s.send(packet(0x10, body));
        clearInterval(pingT); pingT = setInterval(() => send(new Uint8Array([0xC0, 0])), 20000);
      };
      s.onmessage = e => { if (s === ws) onData(new Uint8Array(e.data)); };
      s.onclose = s.onerror = () => { if (s !== ws) return; ws = null; clearInterval(pingT); setUp(false); for (const id of [...known.keys()]) gotLeft(id); retry(); };
    };
    let retrying = false;
    const retry = () => { if (retrying || closed) return; retrying = true; setTimeout(() => { retrying = false; connect(); }, backoff); backoff = Math.min(backoff * 2, 15000); };

    // presence goes out at most 10 times a second, and every 2 seconds even when nothing changed
    setInterval(() => {
      const now = Date.now();
      if (up && myPres && (presDirty && now - lastPresSent >= 100 || now - lastPresSent > 2000)) { presDirty = false; lastPresSent = now; publish({ id: myId, t: 'p', d: myPres }); }
      for (const [id, k] of known) if (now - k.seen > 7000) gotLeft(id);
    }, 50);

    connect();
    setTimeout(() => firePeers([{ peer: myId, isMe: true, sameTab: true, kind: 'viewer', presence: null }], []), 0); // after the game has registered onPeers
    window.addEventListener('pagehide', () => { if (up) publish({ id: myId, t: 'left' }); closed = true; try { ws && ws.close(); } catch (e) { } });

    return {
      name: room,
      relay: true,
      presence(d) { myPres = d; presDirty = true; return Promise.resolve(); },
      emit(topicName, d) { publish({ id: myId, t: 'e', topic: topicName, d }); return Promise.resolve(); },
      on(topicName, cb) { (topicCbs[topicName] = topicCbs[topicName] || []).push(cb); },
      onPeers(cb) { peerCbs.push(cb); },
      onConnection(change, close) { conCbs.push({ change, close }); },
      connected() { return up; },
      status() { return up ? 'online' : tried ? 'joining' : 'server'; },
      peerCount() { return known.size; },
    };
  };
})();
