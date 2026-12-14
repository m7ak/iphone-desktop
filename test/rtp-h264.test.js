'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { H264Depacketizer } = require('../src/main/rtp-h264');

function rtp(seq, ts, marker, payload) {
  const h = Buffer.alloc(12);
  h[0] = 0x80;
  h[1] = (marker ? 0x80 : 0) | 96;
  h.writeUInt16BE(seq & 0xffff, 2);
  h.writeUInt32BE(ts >>> 0, 4);
  h.writeUInt32BE(0x1234, 8);
  return Buffer.concat([h, Buffer.from(payload)]);
}

const SPS = [0x67, 0x64, 0x00, 0x2a, 0xac, 0x2b];
const PPS = [0x68, 0xee, 0x3c, 0x80];
const IDR = [0x65, ...Array.from({ length: 3000 }, (_, i) => (i * 7) & 0xff)];

function collect(d) { const out = []; d.on('frame', f => out.push(f)); return out; }

test('STAP-A + FU-A keyframe is reassembled as Annex-B', () => {
  const d = new H264Depacketizer();
  const frames = collect(d);
  const stap = [24, 0, SPS.length, ...SPS, 0, PPS.length, ...PPS];
  d.push(rtp(1, 9000, false, stap));
  // fragment IDR into 3 FU-A packets
  const body = IDR.slice(1);
  const chunks = [body.slice(0, 1000), body.slice(1000, 2000), body.slice(2000)];
  chunks.forEach((c, i) => {
    const fuInd = (IDR[0] & 0xe0) | 28;
    const fuHdr = (i === 0 ? 0x80 : 0) | (i === 2 ? 0x40 : 0) | (IDR[0] & 0x1f);
    d.push(rtp(2 + i, 9000, i === 2, [fuInd, fuHdr, ...c]));
  });
  assert.strictEqual(frames.length, 1);
  const f = frames[0];
  assert.ok(f.key);
  assert.ok(!f.corrupt);
  const expected = Buffer.concat([
    Buffer.from([0, 0, 0, 1]), Buffer.from(SPS),
    Buffer.from([0, 0, 0, 1]), Buffer.from(PPS),
    Buffer.from([0, 0, 0, 1]), Buffer.from(IDR)
  ]);
  assert.deepStrictEqual(f.data, expected);
});

test('single NAL delta frame, timestamp change flushes without marker', () => {
  const d = new H264Depacketizer();
  const frames = collect(d);
  d.push(rtp(10, 100, false, [0x41, 1, 2, 3]));
  d.push(rtp(11, 200, true, [0x41, 4, 5]));
  assert.strictEqual(frames.length, 2);
  assert.ok(!frames[0].key);
  assert.strictEqual(frames[0].timestamp, 100);
  assert.deepStrictEqual(frames[1].data, Buffer.from([0, 0, 0, 1, 0x41, 4, 5]));
});

test('sequence gap marks the frame corrupt', () => {
  const d = new H264Depacketizer();
  const frames = collect(d);
  d.push(rtp(1, 100, true, [0x41, 1]));
  d.push(rtp(3, 200, true, [0x41, 2]));
  assert.ok(!frames[0].corrupt);
  assert.ok(frames[1].corrupt);
});

test('sequence wrap-around is not loss', () => {
  const d = new H264Depacketizer();
  const frames = collect(d);
  d.push(rtp(65535, 100, true, [0x41, 1]));
  d.push(rtp(0, 200, true, [0x41, 2]));
  assert.ok(!frames[1].corrupt);
});
