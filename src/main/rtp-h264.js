'use strict';
// Receives the RTP/H.264 stream UxPlay forwards with `-vrtp` (rtph264pay -> udpsink)
// and reassembles it into Annex-B access units (one complete frame each)
// that the renderer feeds to WebCodecs' hardware VideoDecoder.
//
// Implements RFC 6184 depacketization: single NAL unit packets (1-23),
// STAP-A aggregation (24) and FU-A fragmentation (28).

const dgram = require('dgram');
const { EventEmitter } = require('events');

const START_CODE = Buffer.from([0, 0, 0, 1]);

class H264Depacketizer extends EventEmitter {
  constructor() {
    super();
    this.reset();
  }

  reset() {
    this.nalus = [];         // NAL units of the access unit being assembled
    this.fu = null;          // FU-A fragments in progress
    this.timestamp = null;
    this.lastSeq = null;
    this.corrupt = false;    // packet loss inside the current access unit
  }

  // Parses one RTP packet. Returns nothing; emits 'frame' with
  // { data: Buffer (Annex-B), timestamp: number (RTP 90 kHz), key: bool, corrupt: bool }
  push(pkt) {
    if (pkt.length < 12) return;
    const version = pkt[0] >> 6;
    if (version !== 2) return;
    const padding = (pkt[0] & 0x20) !== 0;
    const extension = (pkt[0] & 0x10) !== 0;
    const csrcCount = pkt[0] & 0x0f;
    const marker = (pkt[1] & 0x80) !== 0;
    const seq = pkt.readUInt16BE(2);
    const ts = pkt.readUInt32BE(4);

    let offset = 12 + csrcCount * 4;
    if (extension) {
      if (pkt.length < offset + 4) return;
      const extLen = pkt.readUInt16BE(offset + 2);
      offset += 4 + extLen * 4;
    }
    let end = pkt.length;
    if (padding) end -= pkt[pkt.length - 1];
    if (offset >= end) return;

    // A new timestamp means the previous access unit ended (marker was lost).
    if (this.timestamp !== null && ts !== this.timestamp && this.nalus.length) {
      this._flush();
    }
    if (this.lastSeq !== null && ((this.lastSeq + 1) & 0xffff) !== seq) {
      this.corrupt = true;
      this.fu = null;
      this.emit('loss', ((seq - this.lastSeq - 1) & 0xffff));
    }
    this.lastSeq = seq;
    this.timestamp = ts;

    const payload = pkt.subarray(offset, end);
    const nalType = payload[0] & 0x1f;

    if (nalType >= 1 && nalType <= 23) {
      this.nalus.push(Buffer.from(payload));
    } else if (nalType === 24) { // STAP-A
      let p = 1;
      while (p + 2 <= payload.length) {
        const size = payload.readUInt16BE(p);
        p += 2;
        if (size === 0 || p + size > payload.length) break;
        this.nalus.push(Buffer.from(payload.subarray(p, p + size)));
        p += size;
      }
    } else if (nalType === 28) { // FU-A
      if (payload.length < 2) return;
      const fuHeader = payload[1];
      const start = (fuHeader & 0x80) !== 0;
      const stop = (fuHeader & 0x40) !== 0;
      const origType = fuHeader & 0x1f;
      if (start) {
        const nalHeader = (payload[0] & 0xe0) | origType;
        this.fu = [Buffer.from([nalHeader]), Buffer.from(payload.subarray(2))];
      } else if (this.fu) {
        this.fu.push(Buffer.from(payload.subarray(2)));
      } else {
        this.corrupt = true; // middle fragment without a start
      }
      if (stop && this.fu) {
        this.nalus.push(Buffer.concat(this.fu));
        this.fu = null;
      }
    }
    // Other types (STAP-B, MTAP, FU-B) are not produced by rtph264pay: ignored.

    if (marker) this._flush();
  }

  _flush() {
    if (!this.nalus.length) { this.corrupt = false; return; }
    let key = false;
    let sps = null;
    const parts = [];
    for (const n of this.nalus) {
      const t = n[0] & 0x1f;
      if (t === 5) key = true;
      if (t === 7) sps = n;
      parts.push(START_CODE, n);
    }
    this.emit('frame', {
      data: Buffer.concat(parts),
      timestamp: this.timestamp,
      key,
      sps,
      corrupt: this.corrupt
    });
    this.nalus = [];
    this.fu = null;
    this.corrupt = false;
  }
}

// Binds a UDP socket on 127.0.0.1, trying successive ports until one is free.
// Resolves with { socket, port, depacketizer }.
function createRtpReceiver(firstPort, attempts = 20) {
  return new Promise((resolve, reject) => {
    let port = firstPort;
    const tryBind = () => {
      const socket = dgram.createSocket({ type: 'udp4', reuseAddr: false });
      const onError = (err) => {
        socket.close();
        if (err.code === 'EADDRINUSE' && port < firstPort + attempts) {
          port += 1;
          tryBind();
        } else {
          reject(err);
        }
      };
      socket.once('error', onError);
      socket.bind(port, '127.0.0.1', () => {
        socket.removeListener('error', onError);
        // Large receive buffer: IDR frames arrive as bursts of hundreds of packets.
        try { socket.setRecvBufferSize(16 * 1024 * 1024); } catch (_) { /* best effort */ }
        const depacketizer = new H264Depacketizer();
        socket.on('message', (msg) => depacketizer.push(msg));
        socket.on('error', (e) => depacketizer.emit('error', e));
        resolve({ socket, port, depacketizer });
      });
    };
    tryBind();
  });
}

module.exports = { H264Depacketizer, createRtpReceiver };
