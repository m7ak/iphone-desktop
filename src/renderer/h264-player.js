'use strict';
// Low-latency H.264 player: Annex-B access units in, frames drawn on a canvas.
// Uses WebCodecs VideoDecoder (hardware accelerated via D3D11 in Electron on Windows).

(function () {
  function findNalUnits(buf) {
    // returns [{type, start, end}] for an Annex-B buffer
    const out = [];
    let i = 0;
    const n = buf.length;
    let prev = -1;
    while (i + 3 < n) {
      if (buf[i] === 0 && buf[i + 1] === 0 && (buf[i + 2] === 1 || (buf[i + 2] === 0 && buf[i + 3] === 1))) {
        const sc = buf[i + 2] === 1 ? 3 : 4;
        if (prev >= 0) out[out.length - 1].end = i;
        prev = i + sc;
        out.push({ type: buf[prev] & 0x1f, start: prev, end: n });
        i += sc;
      } else {
        i++;
      }
    }
    return out;
  }

  function hex2(v) { return v.toString(16).padStart(2, '0'); }

  class H264Player {
    constructor(canvas, { onFirstFrame, onSize, onError } = {}) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
      this.decoder = null;
      this.spsKey = '';
      this.needKey = true;
      this.onFirstFrame = onFirstFrame || (() => {});
      this.onSize = onSize || (() => {});
      this.onError = onError || (() => {});
      this.hasFrame = false;
      this.tsBase = null;
      this.lastRtp = 0;
      this.tsAcc = 0;
      this.frames = 0;
      this.dropped = 0;
    }

    reset() {
      if (this.decoder && this.decoder.state !== 'closed') { try { this.decoder.close(); } catch (_) { /* ignore */ } }
      this.decoder = null;
      this.spsKey = '';
      this.needKey = true;
      this.hasFrame = false;
      this.tsBase = null;
    }

    configure(codec) {
      if (this.decoder && this.decoder.state !== 'closed') { try { this.decoder.close(); } catch (_) { /* ignore */ } }
      const config = { codec, optimizeForLatency: true, hardwareAcceleration: 'no-preference' };
      // No "description" => the decoder expects Annex-B with in-band SPS/PPS.
      this.decoder = new VideoDecoder({
        output: (frame) => this.draw(frame),
        error: (e) => {
          console.warn('decoder error', e);
          this.needKey = true;
          this.spsKey = '';           // force re-configure on next keyframe
          this.onError(e);
        }
      });
      this.decoder.configure(config);
      this.needKey = true;
    }

    // 32-bit RTP timestamp (90 kHz) -> monotonically increasing microseconds
    toMicros(rtp) {
      if (this.tsBase === null) { this.tsBase = rtp; this.lastRtp = rtp; this.tsAcc = 0; }
      const delta = (rtp - this.lastRtp) >>> 0;
      if (delta < 0x80000000) this.tsAcc += delta;
      this.lastRtp = rtp;
      return Math.round(this.tsAcc * 1e6 / 90000);
    }

    feed({ data, timestamp, key }) {
      const buf = data instanceof Uint8Array ? data : new Uint8Array(data);
      if (key) {
        const nals = findNalUnits(buf);
        const sps = nals.find(n => n.type === 7);
        if (sps) {
          const s = buf.subarray(sps.start, sps.end);
          const key2 = Array.from(s.subarray(0, Math.min(s.length, 64))).join(',');
          if (key2 !== this.spsKey || !this.decoder || this.decoder.state === 'closed') {
            this.spsKey = key2;
            // avc1.PPCCLL from profile_idc, constraint flags, level_idc
            this.configure(`avc1.${hex2(s[1])}${hex2(s[2])}${hex2(s[3])}`);
          }
        }
      }
      if (!this.decoder || this.decoder.state !== 'configured') return;
      if (this.needKey && !key) return;
      // Never drop delta frames: AirPlay sends few IDR frames, so a dropped reference
      // frame would corrupt the picture until the next one. Hardware decode keeps up.
      this.needKey = false;
      try {
        this.decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp: this.toMicros(timestamp), data: buf }));
      } catch (e) {
        this.needKey = true;
        this.onError(e);
      }
    }

    draw(frame) {
      const w = frame.displayWidth;
      const h = frame.displayHeight;
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
        this.onSize(w, h);
      }
      this.ctx.drawImage(frame, 0, 0, w, h);
      frame.close();
      this.frames++;
      if (!this.hasFrame) { this.hasFrame = true; this.onFirstFrame(w, h); }
    }
  }

  window.H264Player = H264Player;
  window.findNalUnits = findNalUnits;
})();
