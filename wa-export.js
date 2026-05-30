// ════════════════════════════════════════════════════════════
//  WhatsApp Web — full chat exporter (text + replies + reactions + voice)
//  Run in Edge DevTools console with the target chat open.
// ════════════════════════════════════════════════════════════
(async function exportWhatsApp() {
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const log = (...a) => console.log('%c[WA]', 'color:#25d366', ...a);

  // ── 0. Load JSZip on the fly ──
  async function ensureJSZip() {
    if (window.JSZip) return window.JSZip;
    await new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';
      s.onload = res; s.onerror = rej;
      document.head.appendChild(s);
    });
    return window.JSZip;
  }

  // ── 1. Auto-scroll to top to materialize all messages ──
  async function loadAll() {
    const scroller = [...document.querySelectorAll('#main div')]
      .find(d => d.scrollHeight > d.clientHeight && d.querySelector('[data-id]'));
    if (!scroller) { log('⚠ scroll container not found — scroll up manually.'); return; }
    let last = -1, stable = 0;
    while (stable < 3) {
      scroller.scrollTop = 0;
      await sleep(800);
      if (scroller.scrollHeight === last) stable++; else stable = 0;
      last = scroller.scrollHeight;
    }
    log('✅ reached top');
  }

  // ── 2. Materialize one voice blob (click play, wait, pause) ──
  async function materializeVoice(row) {
    let audio = row.querySelector('audio[src^="blob:"]');
    if (audio?.src) return audio;
    const play = row.querySelector('[aria-label="Play voice message"], [aria-label*="voice message" i], span[data-icon="audio-play"]');
    if (!play) return null;
    play.click();
    for (let i = 0; i < 20; i++) {
      await sleep(150);
      audio = row.querySelector('audio[src^="blob:"]');
      if (audio?.src) break;
    }
    if (audio) { audio.pause(); audio.currentTime = 0; }
    return audio;
  }

  // ── 3. Extract a single row → structured object ──
  function parseRow(row) {
    const dataId = row.getAttribute('data-id') || '';
    const outgoing = dataId.startsWith('true_') || !!row.querySelector('.message-out');
    const meta = row.querySelector('[data-pre-plain-text]')?.getAttribute('data-pre-plain-text') || '';
    const m = meta.match(/\[(.*?),\s*(.*?)\]\s*(.*?):\s*$/);

    // reply-quote
    let quote = null;
    const qc = row.querySelector('div[aria-label="Quoted message"], ._amjv, ._amk4');
    if (qc) {
      const qs = qc.querySelectorAll('span[dir="auto"]');
      quote = { author: qs[0]?.innerText || '', text: qs[qs.length - 1]?.innerText || '' };
    }

    // reactions
    const reactions = [];
    row.querySelectorAll('button[aria-label]').forEach(b => {
      const lbl = b.getAttribute('aria-label') || '';
      const rm = lbl.match(/^(\p{Emoji}+)\s*(\d+)?/u);
      if (rm && /reaction|reacted/i.test(lbl)) reactions.push({ emoji: rm[1], count: rm[2] ? +rm[2] : 1 });
    });

    // type / voice
    let type = 'text', voice = null;
    const isVoice = row.querySelector('[aria-label="Play voice message"], [aria-label*="voice message" i], span[data-icon="audio-play"]');
    if (isVoice) {
      type = 'voice';
      const dur = (row.innerText.match(/\b(\d{1,2}:\d{2})\b/) || [])[1] || null;
      voice = { duration: dur, file: null };
    }

    const textEl = row.querySelector('span.selectable-text.copyable-text, .copyable-text span[dir="auto"]');
    const text = (textEl && type === 'text') ? textEl.innerText : '';
    if (type === 'text' && !text && !quote && !reactions.length) return null;

    return {
      time: m ? m[1] : '', date: m ? m[2] : '',
      sender: m ? m[3] : (outgoing ? 'Me' : 'Them'),
      direction: outgoing ? 'out' : 'in',
      type, text: text || (type === 'voice' ? '[voice message]' : ''),
      voice, quote, reactions, _row: row
    };
  }

  // ── 4. Floating UI panel ──
  const panel = document.createElement('div');
  Object.assign(panel.style, {
    position: 'fixed', top: '10px', right: '10px', zIndex: 999999,
    width: '340px', maxHeight: '85vh', overflowY: 'auto',
    background: '#111b21', color: '#e9edef', font: '13px/1.4 system-ui',
    padding: '12px', borderRadius: '10px', boxShadow: '0 4px 20px rgba(0,0,0,.5)'
  });
  panel.innerHTML = `<b>📦 WhatsApp Exporter</b>
    <button id="wa-x" style="float:right;background:none;border:0;color:#8696a0;cursor:pointer;font-size:16px">✕</button>
    <div id="wa-status" style="margin:8px 0;color:#8696a0">Starting…</div>
    <div id="wa-actions" style="display:none;margin:8px 0">
      <button id="wa-json" style="background:#005c4b;color:#fff;border:0;padding:6px 10px;border-radius:6px;cursor:pointer;margin-right:6px">⬇ JSON</button>
      <button id="wa-zip" style="background:#005c4b;color:#fff;border:0;padding:6px 10px;border-radius:6px;cursor:pointer">⬇ Voice ZIP</button>
    </div>
    <div id="wa-list"></div>`;
  document.body.appendChild(panel);
  const $ = id => panel.querySelector(id);
  $('#wa-x').onclick = () => panel.remove();
  const status = $('#wa-status'), list = $('#wa-list');

  // ── 5. Run pipeline ──
  status.textContent = 'Scrolling to load full history…';
  await loadAll();

  status.textContent = 'Extracting messages…';
  const rows = [...document.querySelectorAll('#main div[data-id]')];
  const msgs = rows.map(parseRow).filter(Boolean);
  log(`parsed ${msgs.length} messages`);

  // harvest voice
  const voiceMsgs = msgs.filter(x => x.type === 'voice');
  const blobs = [];   // { fname, blob, url, label, dur }
  let n = 0;
  for (const vm of voiceMsgs) {
    n++;
    status.textContent = `Loading voice ${n}/${voiceMsgs.length}…`;
    const audio = await materializeVoice(vm._row);
    const fname = `voice_${String(n).padStart(3, '0')}_${(vm.date || '').replace(/\//g, '-')}.ogg`;
    vm.voice.file = fname;
    const label = `${vm.date} ${vm.time} · ${vm.sender}`;

    const item = document.createElement('div');
    item.style.cssText = 'border-top:1px solid #222d34;padding:8px 0';
    if (!audio?.src) {
      vm.voice.file = null;
      item.innerHTML = `<div>${label} ${vm.voice.duration || ''}</div><i style="color:#f15c6d">blob unavailable — play manually & re-run</i>`;
    } else {
      const data = await (await fetch(audio.src)).blob();
      const url = URL.createObjectURL(data);
      blobs.push({ fname, blob: data, url, label, dur: vm.voice.duration });
      item.innerHTML = `<div style="margin-bottom:4px">${label} <span style="color:#8696a0">${vm.voice.duration || ''}</span></div>`;
      const p = document.createElement('audio'); p.controls = true; p.src = url; p.style.width = '100%';
      const dl = document.createElement('a'); dl.textContent = '⬇ ' + fname; dl.href = url; dl.download = fname;
      dl.style.cssText = 'display:inline-block;margin-top:4px;color:#53bdeb;cursor:pointer';
      item.append(p, dl);
    }
    list.appendChild(item);
  }

  // strip DOM refs before export
  const clean = msgs.map(({ _row, ...rest }) => rest);

  // ── 6. Wire export buttons ──
  $('#wa-actions').style.display = 'block';
  $('#wa-json').onclick = () => {
    const b = new Blob([JSON.stringify(clean, null, 2)], { type: 'application/json' });
    Object.assign(document.createElement('a'), { href: URL.createObjectURL(b), download: 'whatsapp_chat.json' }).click();
  };
  $('#wa-zip').onclick = async () => {
    if (!blobs.length) return alert('No voice clips captured.');
    status.textContent = 'Zipping…';
    const JSZip = await ensureJSZip();
    const zip = new JSZip();
    blobs.forEach(b => zip.file(b.fname, b.blob));
    zip.file('chat.json', JSON.stringify(clean, null, 2));
    const out = await zip.generateAsync({ type: 'blob' });
    Object.assign(document.createElement('a'), { href: URL.createObjectURL(out), download: 'whatsapp_export.zip' }).click();
    status.textContent = `Done. ${clean.length} msgs · ${blobs.length} voice clips.`;
  };

  status.innerHTML = `✅ <b>${clean.length}</b> messages · <b>${blobs.length}</b> voice clips ready.<br>Play inline below, or export →`;
  log('complete', { messages: clean.length, voice: blobs.length });
})();
