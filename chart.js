"use strict";

// Draws the speed chart of a shift as a PNG image.
//
// The image is made here, without an image package: the pixels go into a
// buffer and zlib turns the buffer into a PNG. The text uses a stroke font, so
// the letters stay clean at any size. The picture is drawn three times too
// large and then averaged down, which makes the lines and the edges smooth.

const zlib = require("node:zlib");

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// A letter is drawn with straight strokes on a box that is 4 units wide and
// 6 units tall: [x, y] with the origin at the top left. y = 0 is the top.
const GLYPH_WIDTH = 4;
const GLYPH_HEIGHT = 6;
const GLYPH_ADVANCE = 5.4;

const GLYPHS = {
  " ": [],
  A: [
    [[0, 6], [0, 2], [2, 0], [4, 2], [4, 6]],
    [[0, 3.6], [4, 3.6]],
  ],
  B: [
    [[0, 6], [0, 0]],
    [[0, 0], [3, 0], [4, 1], [4, 2], [3, 3], [0, 3]],
    [[0, 3], [3, 3], [4, 4], [4, 5], [3, 6], [0, 6]],
  ],
  C: [[[4, 0.6], [3, 0], [1, 0], [0, 1], [0, 5], [1, 6], [3, 6], [4, 5.4]]],
  D: [
    [[0, 0], [0, 6]],
    [[0, 0], [3, 0], [4, 1], [4, 5], [3, 6], [0, 6]],
  ],
  E: [
    [[4, 0], [0, 0], [0, 6], [4, 6]],
    [[0, 3], [3, 3]],
  ],
  F: [
    [[4, 0], [0, 0], [0, 6]],
    [[0, 3], [3, 3]],
  ],
  G: [
    [
      [4, 0.8], [3, 0], [1, 0], [0, 1], [0, 5], [1, 6], [3, 6],
      [4, 5], [4, 3.2], [2.4, 3.2],
    ],
  ],
  H: [
    [[0, 0], [0, 6]],
    [[4, 0], [4, 6]],
    [[0, 3], [4, 3]],
  ],
  I: [
    [[0, 0], [4, 0]],
    [[2, 0], [2, 6]],
    [[0, 6], [4, 6]],
  ],
  J: [[[4, 0], [4, 5], [3, 6], [1, 6], [0, 5]]],
  K: [
    [[0, 0], [0, 6]],
    [[4, 0], [0, 3.8]],
    [[1.4, 2.7], [4, 6]],
  ],
  L: [[[0, 0], [0, 6], [4, 6]]],
  M: [[[0, 6], [0, 0], [2, 3.2], [4, 0], [4, 6]]],
  N: [[[0, 6], [0, 0], [4, 6], [4, 0]]],
  O: [[[1, 0], [3, 0], [4, 1], [4, 5], [3, 6], [1, 6], [0, 5], [0, 1], [1, 0]]],
  P: [[[0, 6], [0, 0], [3, 0], [4, 1], [4, 2], [3, 3], [0, 3]]],
  Q: [
    [[1, 0], [3, 0], [4, 1], [4, 5], [3, 6], [1, 6], [0, 5], [0, 1], [1, 0]],
    [[2.4, 4.4], [4, 6]],
  ],
  R: [
    [[0, 6], [0, 0], [3, 0], [4, 1], [4, 2], [3, 3], [0, 3]],
    [[1.8, 3], [4, 6]],
  ],
  S: [
    [
      [4, 0.6], [3, 0], [1, 0], [0, 1], [0, 2], [1, 3], [3, 3],
      [4, 4], [4, 5], [3, 6], [1, 6], [0, 5.4],
    ],
  ],
  T: [
    [[0, 0], [4, 0]],
    [[2, 0], [2, 6]],
  ],
  U: [[[0, 0], [0, 5], [1, 6], [3, 6], [4, 5], [4, 0]]],
  V: [[[0, 0], [2, 6], [4, 0]]],
  W: [[[0, 0], [1, 6], [2, 3.4], [3, 6], [4, 0]]],
  X: [
    [[0, 0], [4, 6]],
    [[4, 0], [0, 6]],
  ],
  Y: [
    [[0, 0], [2, 3], [4, 0]],
    [[2, 3], [2, 6]],
  ],
  Z: [[[0, 0], [4, 0], [0, 6], [4, 6]]],
  "0": [[[1, 0], [3, 0], [4, 1], [4, 5], [3, 6], [1, 6], [0, 5], [0, 1], [1, 0]]],
  "1": [[[1, 1.2], [2, 0], [2, 6]]],
  "2": [[[0, 1], [1, 0], [3, 0], [4, 1], [4, 2], [0, 6], [4, 6]]],
  "3": [
    [[0, 0.6], [1, 0], [3, 0], [4, 1], [3, 3], [1.2, 3]],
    [[3, 3], [4, 4], [4, 5], [3, 6], [1, 6], [0, 5.4]],
  ],
  "4": [[[3, 6], [3, 0], [0, 4.2], [4, 4.2]]],
  "5": [
    [[4, 0], [0, 0], [0, 2.8], [3, 2.8], [4, 3.8], [4, 5], [3, 6], [1, 6], [0, 5.4]],
  ],
  "6": [
    [[3.4, 0], [1, 0], [0, 1], [0, 5], [1, 6], [3, 6], [4, 5], [4, 4], [3, 3], [1, 3], [0, 4]],
  ],
  "7": [[[0, 0], [4, 0], [1.6, 6]]],
  "8": [
    [[1, 0], [3, 0], [4, 1], [3, 3], [1, 3], [0, 1], [1, 0]],
    [[1, 3], [0, 4], [0, 5], [1, 6], [3, 6], [4, 5], [4, 4], [3, 3]],
  ],
  "9": [
    [[1, 6], [3, 6], [4, 5], [4, 1], [3, 0], [1, 0], [0, 1], [0, 2], [1, 3], [3, 3], [4, 2]],
  ],
  ".": [[[2, 5.7], [2, 5.9]]],
  ",": [[[2.2, 5.2], [1.8, 6.2]]],
  ":": [
    [[2, 1.9], [2, 2.1]],
    [[2, 4.9], [2, 5.1]],
  ],
  "-": [[[1, 3], [3, 3]]],
  "/": [[[0, 6], [4, 0]]],
  "(": [[[3, 0], [1.4, 2], [1.4, 4], [3, 6]]],
  ")": [[[1, 0], [2.6, 2], [2.6, 4], [1, 6]]],
  "?": [
    [[0, 1], [1, 0], [3, 0], [4, 1], [4, 2], [2, 3.4]],
    [[2, 5.4], [2, 5.9]],
  ],
};

const STYLE = {
  width: 1440,
  height: 800,
  // The picture is drawn this many times too large, then averaged down.
  supersample: 3,
  // Room for the labels: the speed on the left, the speed limits on the right.
  left: 170,
  right: 260,
  top: 130,
  bottom: 110,
  background: "#ffffff",
  axis: "#c9ccd1",
  grid: "#eef0f2",
  label: "#5b6068",
  line: "#ed4245",
  limit: "#b0b5bc",
  stop: "#4f545c",
  signal: {
    clear: "#2fa84f",
    caution: "#e0a800",
    stop: "#d13438",
  },
};

const TEXT = {
  tick: 26,
  legend: 22,
  signal: 20,
  axis: 22,
};

/** "#5865f2" is [88, 101, 242]. */
function rgbOf(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex));
  const clean = match ? match[1] : "000000";
  return [0, 2, 4].map((i) => parseInt(clean.slice(i, i + 2), 16));
}

/** `amount` of `color` mixed into `other`, so a line can look weaker. */
function mix(color, other, amount) {
  return color.map((value, i) => Math.round(value * amount + other[i] * (1 - amount)));
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) {
    c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** One PNG chunk: length, type, data, CRC. */
function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);

  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);

  return Buffer.concat([length, body, crc]);
}

/** Encodes 8-bit RGB pixels as a PNG. */
function encodePng(width, height, rgb) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // 8 bits per channel
  header[9] = 2; // truecolor, no alpha

  // Every row starts with the filter byte 0 (none).
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * A bitmap with the drawing calls the chart needs. The calls use the size of
 * the final picture; the bitmap keeps a larger buffer inside.
 */
class Bitmap {
  constructor(width, height, supersample, background) {
    this.width = width;
    this.height = height;
    this.supersample = supersample;
    this.buffer = Buffer.alloc(width * height * supersample * supersample * 3);

    const [r, g, b] = background;
    for (let i = 0; i < this.buffer.length; i += 3) {
      this.buffer[i] = r;
      this.buffer[i + 1] = g;
      this.buffer[i + 2] = b;
    }
  }

  get columns() {
    return this.width * this.supersample;
  }

  get rows() {
    return this.height * this.supersample;
  }

  pixel(x, y, color) {
    if (x < 0 || y < 0 || x >= this.columns || y >= this.rows) {
      return;
    }

    const i = (y * this.columns + x) * 3;
    this.buffer[i] = color[0];
    this.buffer[i + 1] = color[1];
    this.buffer[i + 2] = color[2];
  }

  /** A solid rectangle, in the coordinates of the final picture. */
  fill(x0, y0, w, h, color) {
    const s = this.supersample;
    const left = Math.round(x0 * s);
    const top = Math.round(y0 * s);
    const right = Math.round((x0 + w) * s);
    const bottom = Math.round((y0 + h) * s);

    for (let y = top; y < bottom; y += 1) {
      for (let x = left; x < right; x += 1) {
        this.pixel(x, y, color);
      }
    }
  }

  line(x0, y0, x1, y1, color, size = 1) {
    const s = this.supersample;
    const ax = x0 * s;
    const ay = y0 * s;
    const bx = x1 * s;
    const by = y1 * s;

    const steps = Math.max(Math.ceil(Math.abs(bx - ax)), Math.ceil(Math.abs(by - ay)), 1);
    const brush = Math.max(1, Math.round(size * s));
    const half = Math.floor(brush / 2);

    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const x = Math.round(ax + (bx - ax) * t);
      const y = Math.round(ay + (by - ay) * t);

      for (let dy = 0; dy < brush; dy += 1) {
        for (let dx = 0; dx < brush; dx += 1) {
          this.pixel(x - half + dx, y - half + dy, color);
        }
      }
    }
  }

  /** A thick line through a list of points, so a curve looks smooth. */
  polyline(points, color, size = 1) {
    for (let i = 1; i < points.length; i += 1) {
      this.line(points[i - 1].x, points[i - 1].y, points[i].x, points[i].y, color, size);
    }
  }

  dot(cx, cy, radius, color) {
    const s = this.supersample;
    const centerX = cx * s;
    const centerY = cy * s;
    const r = radius * s;

    for (let dy = -r; dy <= r; dy += 1) {
      for (let dx = -r; dx <= r; dx += 1) {
        if (dx * dx + dy * dy <= r * r + r) {
          this.pixel(Math.round(centerX + dx), Math.round(centerY + dy), color);
        }
      }
    }
  }

  dashedLine(y, x0, x1, color, dash = 9, gap = 8, size = 2) {
    for (let x = x0; x < x1; x += dash + gap) {
      this.fill(x, y, Math.min(dash, x1 - x), size, color);
    }
  }

  verticalDashes(x, y0, y1, color, dash = 7, gap = 8, size = 2) {
    for (let y = y0; y < y1; y += dash + gap) {
      this.fill(x, y, size, Math.min(dash, y1 - y), color);
    }
  }

  /** A triangle that points down, used for a signal. */
  triangleDown(cx, top, width, height, color) {
    const step = 1 / this.supersample;

    for (let row = 0; row < height; row += step) {
      const half = (width / 2) * (row / height);
      for (let x = cx - half; x <= cx + half; x += step) {
        this.pixel(
          Math.round(x * this.supersample),
          Math.round((top + row) * this.supersample),
          color,
        );
      }
    }
  }

  /** The text is one size tall from the top of a capital letter to the bottom. */
  textWidth(text, size) {
    const unit = size / GLYPH_HEIGHT;
    return String(text).length * GLYPH_ADVANCE * unit - (GLYPH_ADVANCE - GLYPH_WIDTH) * unit;
  }

  text(x, y, text, color, size = TEXT.tick) {
    const unit = size / GLYPH_HEIGHT;
    const thickness = Math.max(1.4, size * 0.13);
    let cursor = x;

    for (const char of String(text).toUpperCase()) {
      const strokes = GLYPHS[char] || GLYPHS["?"];

      for (const stroke of strokes) {
        for (let i = 1; i < stroke.length; i += 1) {
          const ax = cursor + stroke[i - 1][0] * unit;
          const ay = y + stroke[i - 1][1] * unit;
          const bx = cursor + stroke[i][0] * unit;
          const by = y + stroke[i][1] * unit;

          this.line(ax, ay, bx, by, color, thickness);
          // A small dot at each corner closes the join of two strokes.
          this.dot(ax, ay, thickness / 2, color);
          this.dot(bx, by, thickness / 2, color);
        }
      }

      cursor += GLYPH_ADVANCE * unit;
    }
  }

  rightText(x, y, text, color, size = TEXT.tick) {
    this.text(x - this.textWidth(text, size), y, text, color, size);
  }

  centerText(cx, y, text, color, size = TEXT.tick) {
    this.text(cx - Math.round(this.textWidth(text, size) / 2), y, text, color, size);
  }

  /** Averaging the small squares down gives the smooth edges. */
  toPng() {
    const s = this.supersample;
    const total = s * s;
    const out = Buffer.alloc(this.width * this.height * 3);

    for (let y = 0; y < this.height; y += 1) {
      for (let x = 0; x < this.width; x += 1) {
        let r = 0;
        let g = 0;
        let b = 0;

        for (let sy = 0; sy < s; sy += 1) {
          let i = ((y * s + sy) * this.columns + x * s) * 3;
          for (let sx = 0; sx < s; sx += 1) {
            r += this.buffer[i];
            g += this.buffer[i + 1];
            b += this.buffer[i + 2];
            i += 3;
          }
        }

        const o = (y * this.width + x) * 3;
        out[o] = Math.round(r / total);
        out[o + 1] = Math.round(g / total);
        out[o + 2] = Math.round(b / total);
      }
    }

    return encodePng(this.width, this.height, out);
  }
}

/** A round step for the time axis, so the labels read 20, 30, 60 seconds. */
function timeStep(seconds) {
  const steps = [1, 2, 5, 10, 15, 20, 30, 60, 120, 300, 600, 1800];
  return steps.find((step) => step >= seconds) || Math.ceil(seconds / 1800) * 1800;
}

/**
 * A curve through the points, in the shape of a real speed run: no sharp
 * corners and no overshoot past the samples (monotone cubic).
 */
function smoothCurve(points) {
  const count = points.length;
  if (count < 3) {
    return points;
  }

  const dx = [];
  const delta = [];
  for (let i = 0; i < count - 1; i += 1) {
    dx[i] = points[i + 1].x - points[i].x;
    delta[i] = dx[i] === 0 ? 0 : (points[i + 1].y - points[i].y) / dx[i];
  }

  const slope = new Array(count);
  slope[0] = delta[0];
  slope[count - 1] = delta[count - 2];

  for (let i = 1; i < count - 1; i += 1) {
    if (delta[i - 1] * delta[i] <= 0) {
      slope[i] = 0;
    } else {
      const w1 = 2 * dx[i] + dx[i - 1];
      const w2 = dx[i] + 2 * dx[i - 1];
      slope[i] = (w1 + w2) / (w1 / delta[i - 1] + w2 / delta[i]);
    }
  }

  // The limiter of Fritsch and Carlson keeps the curve between the samples.
  for (let i = 0; i < count - 1; i += 1) {
    if (delta[i] === 0) {
      slope[i] = 0;
      slope[i + 1] = 0;
      continue;
    }

    const a = slope[i] / delta[i];
    const b = slope[i + 1] / delta[i];
    const size = Math.hypot(a, b);

    if (size > 3) {
      slope[i] = ((3 * a) / size) * delta[i];
      slope[i + 1] = ((3 * b) / size) * delta[i];
    }
  }

  const curve = [];
  const steps = 5;

  for (let i = 0; i < count - 1; i += 1) {
    for (let k = 0; k < steps; k += 1) {
      const t = k / steps;
      const t2 = t * t;
      const t3 = t2 * t;

      const h00 = 2 * t3 - 3 * t2 + 1;
      const h10 = t3 - 2 * t2 + t;
      const h01 = -2 * t3 + 3 * t2;
      const h11 = t3 - t2;

      curve.push({
        x: points[i].x + (points[i + 1].x - points[i].x) * t,
        y:
          h00 * points[i].y +
          h10 * dx[i] * slope[i] +
          h01 * points[i + 1].y +
          h11 * dx[i] * slope[i + 1],
      });
    }
  }

  curve.push(points[count - 1]);
  return curve;
}

/** The times where the train comes to a full stop after it has moved. */
function stopTimes(samples) {
  const times = [];

  for (let i = 1; i < samples.length; i += 1) {
    if (samples[i].speed === 0 && samples[i - 1].speed > 0) {
      times.push(samples[i].t);
    }
  }

  return times;
}

/**
 * Draws the speed of a shift: time on the X axis, speed on the Y axis, a red
 * curve with a dot every few samples, a dashed line for every speed limit, a
 * dotted line and a mark at every stop, and a coloured mark at every signal.
 *
 * @param {{t: number, speed: number}[]} samples time in seconds, speed in km/h
 * @param {{limits?: number[], signals?: {t: number, name?: string, state?: string}[]}} options
 * @returns {Buffer} a PNG image
 */
function renderShiftChart(samples, options = {}) {
  const limits = options.limits || [];
  const signals = options.signals || [];

  const color = {
    background: rgbOf(STYLE.background),
    axis: rgbOf(STYLE.axis),
    grid: rgbOf(STYLE.grid),
    label: rgbOf(STYLE.label),
    line: rgbOf(STYLE.line),
    limit: rgbOf(STYLE.limit),
    stop: rgbOf(STYLE.stop),
    signal: {
      clear: rgbOf(STYLE.signal.clear),
      caution: rgbOf(STYLE.signal.caution),
      stop: rgbOf(STYLE.signal.stop),
    },
  };

  const chart = new Bitmap(STYLE.width, STYLE.height, STYLE.supersample, color.background);
  const list = (samples || []).filter(
    (sample) => Number.isFinite(sample.t) && Number.isFinite(sample.speed),
  );

  if (list.length < 2) {
    chart.centerText(STYLE.width / 2, STYLE.height / 2 - 30, "No speed data yet", color.label, 44);
    return chart.toPng();
  }

  const left = STYLE.left;
  const right = STYLE.width - STYLE.right;
  const top = STYLE.top;
  const bottom = STYLE.height - STYLE.bottom;

  const duration = Math.max(1, list[list.length - 1].t);
  const values = [...list.map((sample) => sample.speed), ...limits, 0];
  const speedStep = 40;
  const yMax = Math.max(speedStep, Math.ceil(Math.max(...values) / speedStep) * speedStep);

  const xOf = (t) => left + (t / duration) * (right - left);
  const yOf = (speed) => bottom - (speed / yMax) * (bottom - top);

  // The grid of the speed axis, with a label at every line.
  for (let value = 0; value <= yMax; value += speedStep) {
    const y = Math.round(yOf(value));
    chart.fill(left, y, right - left, 1, color.grid);
    chart.rightText(left - 26, y - 13, value, color.label, TEXT.tick);
  }

  // The grid of the time axis.
  const step = timeStep(duration / 8);
  for (let t = 0; t <= duration; t += step) {
    const x = Math.round(xOf(t));
    chart.fill(x, top, 1, bottom - top, color.grid);
    chart.centerText(x, bottom + 20, Math.round(t), color.label, TEXT.tick);
  }

  // The axes.
  chart.fill(left, top, 2, bottom - top + 2, color.axis);
  chart.fill(left, bottom, right - left, 2, color.axis);

  // The speed limits: a dashed line across the chart and a label on the right.
  for (const limit of limits) {
    if (limit > yMax) {
      continue;
    }

    const y = Math.round(yOf(limit));
    chart.dashedLine(y, left + 2, right, color.limit);
    chart.text(right + 22, y - 11, `${limit} limit`, color.limit, TEXT.axis);
  }

  // The stops: a dotted line, a mark on the time axis and a short label.
  for (const t of stopTimes(list)) {
    const x = Math.round(xOf(t));
    chart.verticalDashes(x, top + 2, bottom, mix(color.stop, color.background, 0.32), 4, 10, 2);
    chart.fill(x - 7, bottom - 9, 14, 14, color.stop);
  }

  // The signals: a faint dashed line, a triangle at the top and the name.
  for (const signal of signals) {
    if (!Number.isFinite(signal.t) || signal.t < 0 || signal.t > duration) {
      continue;
    }

    const state = signal.state === "stop" || signal.state === "caution" ? signal.state : "clear";
    const tint = color.signal[state];
    const x = Math.round(xOf(signal.t));

    chart.verticalDashes(x, top + 2, bottom, mix(tint, color.background, 0.3), 11, 11, 2);
    chart.triangleDown(x, top - 26, 20, 22, tint);

    if (signal.name) {
      chart.centerText(x, top - 64, signal.name, tint, TEXT.signal);
    }
  }

  // The speed itself: a smooth red curve with a dot every few samples.
  const curve = smoothCurve(
    list.map((sample) => ({ x: xOf(sample.t), y: yOf(sample.speed) })),
  );
  chart.polyline(curve, color.line, 5);

  const pointStep = list.length > 60 ? 5 : 1;
  for (let i = 0; i < list.length; i += pointStep) {
    chart.dot(xOf(list[i].t), yOf(list[i].speed), 4, color.line);
  }

  // The names of the axes.
  chart.rightText(left - 26, top - 64, "km/h", color.label, TEXT.axis);
  chart.rightText(right, bottom + 66, "Time (s)", color.label, TEXT.axis);

  // The legend, so the marks of the chart are easy to read.
  let cursor = left;
  const legendY = 20;
  const swatch = 26;

  const legend = (draw, label) => {
    draw(cursor, legendY);
    chart.text(cursor + swatch + 10, legendY, label, color.label, TEXT.legend);
    cursor += swatch + 10 + chart.textWidth(label, TEXT.legend) + 40;
  };

  legend((x, y) => chart.line(x, y + 10, x + 22, y + 10, color.line, 5), "Speed");
  legend((x, y) => chart.fill(x + 5, y + 4, 16, 16, color.stop), "Stop");
  legend((x, y) => chart.fill(x + 5, y + 4, 16, 16, color.signal.clear), "Clear");
  legend((x, y) => chart.fill(x + 5, y + 4, 16, 16, color.signal.caution), "Caution");
  legend((x, y) => chart.fill(x + 5, y + 4, 16, 16, color.signal.stop), "Stop signal");

  return chart.toPng();
}

module.exports = { renderShiftChart, stopTimes };
