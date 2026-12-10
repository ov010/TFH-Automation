"use strict";

// Draws the speed chart of a shift as a PNG image.
//
// The image is made here, without an image package: the pixels go into a
// buffer, zlib turns the buffer into a PNG, and a small 5x7 font draws the
// labels. Every phone that runs the bot can draw the chart this way.

const zlib = require("node:zlib");

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// One glyph is 5 pixels wide and 7 pixels high.
const FONT = {
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00001", "00010", "00100", "01000", "11111"],
  "3": ["11111", "00010", "00100", "00010", "00001", "10001", "01110"],
  "4": ["00010", "00110", "01010", "10010", "11111", "00010", "00010"],
  "5": ["11111", "10000", "11110", "00001", "00001", "10001", "01110"],
  "6": ["00110", "01000", "10000", "11110", "10001", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "01000", "01000", "01000"],
  "8": ["01110", "10001", "10001", "01110", "10001", "10001", "01110"],
  "9": ["01110", "10001", "10001", "01111", "00001", "00010", "01100"],
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01111"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  J: ["00111", "00010", "00010", "00010", "00010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10001", "10101", "10010", "01101"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10001", "10101", "10101", "11011", "10001"],
  X: ["10001", "10001", "01010", "00100", "01010", "10001", "10001"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  ":": ["00000", "00100", "00100", "00000", "00100", "00100", "00000"],
  ".": ["00000", "00000", "00000", "00000", "00000", "00110", "00110"],
  "-": ["00000", "00000", "00000", "11111", "00000", "00000", "00000"],
  "/": ["00001", "00001", "00010", "00100", "01000", "10000", "10000"],
  "(": ["00010", "00100", "01000", "01000", "01000", "00100", "00010"],
  ")": ["01000", "00100", "00010", "00010", "00010", "00100", "01000"],
  "?": ["01110", "10001", "00001", "00010", "00100", "00000", "00100"],
};

const STYLE = {
  width: 900,
  height: 440,
  // Room for the axis labels: the speed on the left, the speed limits on the right.
  left: 74,
  right: 132,
  top: 34,
  bottom: 52,
  background: "#ffffff",
  axis: "#c9ccd1",
  grid: "#eef0f2",
  label: "#70757d",
  line: "#ed4245",
  limit: "#aab0b7",
};

/** "#5865f2" is [88, 101, 242]. */
function rgbOf(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex));
  const clean = match ? match[1] : "000000";
  return [0, 2, 4].map((i) => parseInt(clean.slice(i, i + 2), 16));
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

/** A small bitmap with the few drawing calls the chart needs. */
class Bitmap {
  constructor(width, height, background) {
    this.width = width;
    this.height = height;
    this.rgb = Buffer.alloc(width * height * 3);
    this.fill(0, 0, width, height, background);
  }

  pixel(x, y, color) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) {
      return;
    }

    const i = (y * this.width + x) * 3;
    this.rgb[i] = color[0];
    this.rgb[i + 1] = color[1];
    this.rgb[i + 2] = color[2];
  }

  fill(x0, y0, w, h, color) {
    for (let y = y0; y < y0 + h; y += 1) {
      for (let x = x0; x < x0 + w; x += 1) {
        this.pixel(x, y, color);
      }
    }
  }

  line(x0, y0, x1, y1, color, size = 1) {
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    const half = Math.floor(size / 2);

    for (let i = 0; i <= steps; i += 1) {
      const t = i / steps;
      const x = Math.round(x0 + (x1 - x0) * t);
      const y = Math.round(y0 + (y1 - y0) * t);
      this.fill(x - half, y - half, size, size, color);
    }
  }

  dot(cx, cy, radius, color) {
    for (let y = -radius; y <= radius; y += 1) {
      for (let x = -radius; x <= radius; x += 1) {
        if (x * x + y * y <= radius * radius + radius) {
          this.pixel(cx + x, cy + y, color);
        }
      }
    }
  }

  dashedLine(y, x0, x1, color, dash = 10, gap = 7, size = 2) {
    for (let x = x0; x < x1; x += dash + gap) {
      this.fill(x, y, Math.min(dash, x1 - x), size, color);
    }
  }

  textWidth(text, scale = 2) {
    return String(text).length * 6 * scale - scale;
  }

  text(x, y, text, color, scale = 2) {
    let cursor = x;

    for (const char of String(text).toUpperCase()) {
      const glyph = FONT[char] || FONT["?"];

      glyph.forEach((row, rowIndex) => {
        for (let column = 0; column < row.length; column += 1) {
          if (row[column] === "1") {
            this.fill(cursor + column * scale, y + rowIndex * scale, scale, scale, color);
          }
        }
      });

      cursor += 6 * scale;
    }
  }

  rightText(x, y, text, color, scale = 2) {
    this.text(x - this.textWidth(text, scale), y, text, color, scale);
  }

  centerText(cx, y, text, color, scale = 2) {
    this.text(cx - Math.round(this.textWidth(text, scale) / 2), y, text, color, scale);
  }
}

/** A round step for the time axis, so the labels read 5, 10, 20, 30 seconds. */
function timeStep(seconds) {
  const steps = [1, 2, 5, 10, 15, 20, 30, 60, 120, 300, 600, 1800];
  return steps.find((step) => step >= seconds) || Math.ceil(seconds / 1800) * 1800;
}

/**
 * Draws the speed of a shift: time on the X axis, speed on the Y axis, a red
 * line with one dot per sample, and a dashed line for every speed limit.
 *
 * @param {{t: number, speed: number}[]} samples time in seconds, speed in km/h
 * @param {number[]} limits the speed limits to draw
 * @returns {Buffer} a PNG image
 */
function renderShiftChart(samples, limits = []) {
  const colors = {
    background: rgbOf(STYLE.background),
    axis: rgbOf(STYLE.axis),
    grid: rgbOf(STYLE.grid),
    label: rgbOf(STYLE.label),
    line: rgbOf(STYLE.line),
    limit: rgbOf(STYLE.limit),
  };

  const chart = new Bitmap(STYLE.width, STYLE.height, colors.background);
  const list = (samples || []).filter(
    (sample) => Number.isFinite(sample.t) && Number.isFinite(sample.speed),
  );

  if (list.length < 2) {
    chart.centerText(
      STYLE.width / 2,
      STYLE.height / 2 - 14,
      "No speed data yet",
      colors.label,
      3,
    );
    return encodePng(STYLE.width, STYLE.height, chart.rgb);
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
    chart.fill(left, y, right - left, 1, colors.grid);
    chart.rightText(left - 12, y - 7, value, colors.label);
  }

  // The grid of the time axis.
  const xStep = timeStep(duration / 8);
  for (let t = 0; t <= duration; t += xStep) {
    const x = Math.round(xOf(t));
    chart.fill(x, top, 1, bottom - top, colors.grid);
    chart.centerText(x, bottom + 10, Math.round(t), colors.label);
  }

  // The axes.
  chart.fill(left, top, 2, bottom - top + 2, colors.axis);
  chart.fill(left, bottom, right - left, 2, colors.axis);

  // The speed limits: a dashed line across the chart and a label on the right.
  for (const limit of limits) {
    if (limit > yMax) {
      continue;
    }

    const y = Math.round(yOf(limit));
    chart.dashedLine(y, left + 2, right, colors.limit);
    chart.text(right + 10, y - 7, `${limit} limit`, colors.limit);
  }

  // The speed itself: a red line with a dot at every sample.
  const points = list.map((sample) => ({
    x: Math.round(xOf(sample.t)),
    y: Math.round(yOf(sample.speed)),
  }));

  for (let i = 1; i < points.length; i += 1) {
    chart.line(points[i - 1].x, points[i - 1].y, points[i].x, points[i].y, colors.line, 3);
  }

  // Dots every sample when they are far apart, otherwise every fifth sample.
  const spacing = points.length > 1 ? Math.abs(points[1].x - points[0].x) : 0;
  const dotEvery = points.length <= 60 || spacing >= 7 ? 1 : 5;
  for (let i = 0; i < points.length; i += dotEvery) {
    chart.dot(points[i].x, points[i].y, 3, colors.line);
  }

  // The names of the axes.
  chart.text(left, top - 27, "Speed (km/h)", colors.label);
  chart.rightText(right, bottom + 34, "Time (s)", colors.label);

  return encodePng(STYLE.width, STYLE.height, chart.rgb);
}

module.exports = { renderShiftChart };
