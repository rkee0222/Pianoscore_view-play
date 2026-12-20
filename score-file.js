const maxScore = 12 * 1024 * 1024;
const maxArchive = 40 * 1024 * 1024;

export function decodeMusicXML(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  const match = new TextDecoder().decode(bytes.subarray(0, 160)).match(/encoding\s*=\s*['"]([^'"]+)/i);
  return new TextDecoder(match?.[1] || "utf-8").decode(bytes);
}

function zipEntries(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = offset => view.getUint16(offset, true);
  const u32 = offset => view.getUint32(offset, true);
  const earliest = Math.max(0, bytes.length - 65557);
  let end = bytes.length - 22;
  for (; end >= earliest; end -= 1) {
    if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length) break;
  }
  if (end < earliest || u16(end + 4) || u16(end + 6)) throw new Error("Invalid archive");
  const count = u16(end + 10);
  const offset = u32(end + 16);
  const limit = offset + u32(end + 12);
  if (count === 0xffff || limit > end) throw new Error("Invalid archive index");

  const entries = new Map();
  let index = offset;
  for (let item = 0; item < count; item += 1) {
    if (index + 46 > limit || u32(index) !== 0x02014b50) throw new Error("Invalid archive entry");
    const nameEnd = index + 46 + u16(index + 28);
    const next = nameEnd + u16(index + 30) + u16(index + 32);
    if (next > limit) throw new Error("Invalid archive entry");
    const name = new TextDecoder().decode(bytes.subarray(index + 46, nameEnd));
    entries.set(name, {
      flags: u16(index + 8), method: u16(index + 10), packed: u32(index + 20),
      size: u32(index + 24), start: u32(index + 42),
    });
    index = next;
  }
  return { entries, offset, u16, u32 };
}

async function unpack(bytes, archive, entry, maxLength) {
  if (!entry || (entry.flags & 1) || entry.size > maxLength) throw new Error("Invalid entry");
  const start = entry.start;
  if (start + 30 > archive.offset || archive.u32(start) !== 0x04034b50) throw new Error("Invalid ZIP entry");
  const payloadStart = start + 30 + archive.u16(start + 26) + archive.u16(start + 28);
  const payloadEnd = payloadStart + entry.packed;
  if (payloadEnd > archive.offset) throw new Error("Invalid payload");
  const payload = bytes.subarray(payloadStart, payloadEnd);
  if (entry.method === 0 && payload.length === entry.size) return payload;
  if (entry.method !== 8) throw new Error("Unsupported compression");
  const reader = new Blob([payload]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const result = new Uint8Array(entry.size);
  let cursor = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (cursor + value.length > result.length) throw new Error("Invalid decompressed size");
      result.set(value, cursor);
      cursor += value.length;
    }
  } finally {
    if (cursor !== result.length) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (cursor !== result.length) throw new Error("Incomplete entry");
  return result;
}

async function unpackMXL(bytes) {
  const archive = zipEntries(bytes);
  const manifest = await unpack(bytes, archive, archive.entries.get("META-INF/container.xml"), 64 * 1024);
  const xml = new DOMParser().parseFromString(decodeMusicXML(manifest), "application/xml");
  const rootfiles = [...xml.getElementsByTagNameNS("*", "rootfile")];
  const preferred = rootfiles.find(node =>
    node.getAttribute("media-type") === "application/vnd.recordare.musicxml+xml") || rootfiles[0];
  return unpack(bytes, archive, archive.entries.get(preferred?.getAttribute("full-path")), maxScore);
}

export async function readScoreFile(file) {
  const suffix = file.name.split(".").pop()?.toLowerCase();
  if (!["musicxml", "xml", "mxl"].includes(suffix)) {
    throw new Error("MusicXML(.musicxml, .mxl, .xml) 파일을 선택해 주세요.");
  }
  if (!file.size || file.size > (suffix === "mxl" ? maxArchive : maxScore)) {
    throw new Error("파일이 비어 있거나 너무 커요.");
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (suffix !== "mxl") return bytes;
  try {
    return await unpackMXL(bytes);
  } catch {
    throw new Error("MXL을 열 수 없어요. 원본 프로그램에서 .musicxml로 내보내 다시 열어 보세요.");
  }
}
