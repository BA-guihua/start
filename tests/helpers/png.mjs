// 极简 PNG 解码（8 位、非隔行），避免测试引入第三方依赖。
import { inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };

export function decodePng(buffer) {
  if (!buffer.subarray(0, 8).equals(SIGNATURE)) throw Error('不是 PNG 文件');
  let offset = 8;
  let header = null;
  const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      header = {
        width: body.readUInt32BE(0),
        height: body.readUInt32BE(4),
        bitDepth: body[8],
        colorType: body[9],
        interlace: body[12],
      };
    } else if (type === 'IDAT') {
      idat.push(body);
    } else if (type === 'IEND') {
      break;
    }
    offset += 12 + length;
  }
  if (!header) throw Error('缺少 IHDR');
  const channels = CHANNELS[header.colorType];
  if (header.bitDepth !== 8 || header.interlace !== 0 || !channels) {
    throw Error(`不支持的 PNG：位深 ${header.bitDepth}，颜色类型 ${header.colorType}`);
  }

  const raw = inflateSync(Buffer.concat(idat));
  const stride = header.width * channels;
  const data = new Uint8ClampedArray(header.width * header.height * 4);
  const line = new Uint8Array(stride);
  const previous = new Uint8Array(stride);
  let position = 0;
  for (let y = 0; y < header.height; y += 1) {
    const filter = raw[position];
    position += 1;
    line.set(raw.subarray(position, position + stride));
    position += stride;
    for (let index = 0; index < stride; index += 1) {
      const left = index >= channels ? line[index - channels] : 0;
      const up = previous[index];
      const upLeft = index >= channels ? previous[index - channels] : 0;
      let value = line[index];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) {
        const estimate = left + up - upLeft;
        const pa = Math.abs(estimate - left);
        const pb = Math.abs(estimate - up);
        const pc = Math.abs(estimate - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      line[index] = value & 0xff;
    }
    for (let x = 0; x < header.width; x += 1) {
      const source = x * channels;
      const target = (y * header.width + x) * 4;
      if (channels === 1 || channels === 2) {
        data[target] = line[source];
        data[target + 1] = line[source];
        data[target + 2] = line[source];
        data[target + 3] = channels === 2 ? line[source + 1] : 255;
      } else {
        data[target] = line[source];
        data[target + 1] = line[source + 1];
        data[target + 2] = line[source + 2];
        data[target + 3] = channels === 4 ? line[source + 3] : 255;
      }
    }
    previous.set(line);
  }
  return { width: header.width, height: header.height, data };
}
