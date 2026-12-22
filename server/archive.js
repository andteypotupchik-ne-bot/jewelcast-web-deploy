import fs from 'node:fs'

const CRC_TABLE = new Uint32Array(256)
for (let n = 0; n < 256; n += 1) {
  let c = n
  for (let k = 0; k < 8; k += 1) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  }
  CRC_TABLE[n] = c >>> 0
}

export function crc32Update(crc, buffer) {
  let c = (Number(crc) ^ 0xffffffff) >>> 0
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

export function crc32(buffer) {
  return crc32Update(0, buffer)
}

function dosDateTime(value) {
  const date = value instanceof Date && Number.isFinite(value.getTime()) ? value : new Date()
  const year = Math.max(1980, date.getFullYear())
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2)
  const day = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate()
  return { time: time & 0xffff, date: day & 0xffff }
}

function localHeader({ flags, time, date, crc, size, nameLength }) {
  const header = Buffer.alloc(30)
  header.writeUInt32LE(0x04034b50, 0)
  header.writeUInt16LE(20, 4)
  header.writeUInt16LE(flags, 6)
  header.writeUInt16LE(0, 8)
  header.writeUInt16LE(time, 10)
  header.writeUInt16LE(date, 12)
  header.writeUInt32LE(crc >>> 0, 14)
  header.writeUInt32LE(size >>> 0, 18)
  header.writeUInt32LE(size >>> 0, 22)
  header.writeUInt16LE(nameLength, 26)
  header.writeUInt16LE(0, 28)
  return header
}

function centralHeader({ flags, time, date, crc, size, nameLength, offset }) {
  const header = Buffer.alloc(46)
  header.writeUInt32LE(0x02014b50, 0)
  header.writeUInt16LE(0x0314, 4)
  header.writeUInt16LE(20, 6)
  header.writeUInt16LE(flags, 8)
  header.writeUInt16LE(0, 10)
  header.writeUInt16LE(time, 12)
  header.writeUInt16LE(date, 14)
  header.writeUInt32LE(crc >>> 0, 16)
  header.writeUInt32LE(size >>> 0, 20)
  header.writeUInt32LE(size >>> 0, 24)
  header.writeUInt16LE(nameLength, 28)
  header.writeUInt16LE(0, 30)
  header.writeUInt16LE(0, 32)
  header.writeUInt16LE(0, 34)
  header.writeUInt16LE(0, 36)
  header.writeUInt32LE((0o100644 << 16) >>> 0, 38)
  header.writeUInt32LE(offset >>> 0, 42)
  return header
}

async function writeChunk(res, buffer) {
  if (res.destroyed) throw new Error('client_aborted')
  if (res.write(buffer)) return
  await new Promise((resolve, reject) => {
    const cleanup = () => {
      res.off('drain', onDrain)
      res.off('close', onClose)
      res.off('error', onError)
    }
    const onDrain = () => { cleanup(); resolve() }
    const onClose = () => { cleanup(); reject(new Error('client_aborted')) }
    const onError = (error) => { cleanup(); reject(error) }
    res.once('drain', onDrain)
    res.once('close', onClose)
    res.once('error', onError)
  })
}

async function crc32File(filePath) {
  let crc = 0
  let size = 0
  for await (const chunk of fs.createReadStream(filePath)) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    crc = crc32Update(crc, buffer)
    size += buffer.length
  }
  return { crc, size }
}

// Минимальный ZIP (метод store, без сжатия) с потоковой отдачей: файлы читаются
// с диска и сразу пишутся в ответ, не занимая весь архив в памяти процесса.
export function createZipStream(res) {
  const entries = []
  let offset = 0
  const now = new Date()

  const ensureRoom = (extra) => {
    if (offset + extra > 0xffffffff) throw new Error('archive_too_large')
  }

  async function addBuffer(name, data, mtime = now) {
    const entryName = String(name)
    const nameBuf = Buffer.from(entryName, 'utf8')
    if (!nameBuf.length || nameBuf.length > 0xffff) throw new Error('bad_entry_name')
    const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data)
    if (buffer.length > 0xffffffff) throw new Error('archive_too_large')
    const flags = 0x0800
    const { time, date } = dosDateTime(mtime)
    const crc = crc32(buffer)
    const localOffset = offset
    const header = localHeader({ flags, time, date, crc, size: buffer.length, nameLength: nameBuf.length })
    ensureRoom(header.length + nameBuf.length + buffer.length)
    await writeChunk(res, header)
    await writeChunk(res, nameBuf)
    await writeChunk(res, buffer)
    offset += header.length + nameBuf.length + buffer.length
    entries.push({ nameBuf, flags, time, date, crc, size: buffer.length, offset: localOffset })
  }

  async function addFile(name, filePath, mtime = now) {
    const entryName = String(name)
    const nameBuf = Buffer.from(entryName, 'utf8')
    if (!nameBuf.length || nameBuf.length > 0xffff) throw new Error('bad_entry_name')
    const { crc, size } = await crc32File(filePath)
    if (size > 0xffffffff) throw new Error('archive_too_large')
    const flags = 0x0800
    const { time, date } = dosDateTime(mtime)
    const localOffset = offset
    const header = localHeader({ flags, time, date, crc, size, nameLength: nameBuf.length })
    ensureRoom(header.length + nameBuf.length + size)
    await writeChunk(res, header)
    await writeChunk(res, nameBuf)
    offset += header.length + nameBuf.length
    let written = 0
    for await (const chunk of fs.createReadStream(filePath)) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      written += buffer.length
      await writeChunk(res, buffer)
      offset += buffer.length
    }
    if (written !== size) throw new Error('file_changed')
    entries.push({ nameBuf, flags, time, date, crc, size, offset: localOffset })
  }

  async function finish() {
    const centralStart = offset
    for (const entry of entries) {
      const header = centralHeader({
        flags: entry.flags,
        time: entry.time,
        date: entry.date,
        crc: entry.crc,
        size: entry.size,
        nameLength: entry.nameBuf.length,
        offset: entry.offset,
      })
      ensureRoom(header.length + entry.nameBuf.length)
      await writeChunk(res, header)
      await writeChunk(res, entry.nameBuf)
      offset += header.length + entry.nameBuf.length
    }
    const centralSize = offset - centralStart
    if (entries.length > 0xffff) throw new Error('archive_too_large')
    const eocd = Buffer.alloc(22)
    eocd.writeUInt32LE(0x06054b50, 0)
    eocd.writeUInt16LE(0, 4)
    eocd.writeUInt16LE(0, 6)
    eocd.writeUInt16LE(entries.length, 8)
    eocd.writeUInt16LE(entries.length, 10)
    eocd.writeUInt32LE(centralSize >>> 0, 12)
    eocd.writeUInt32LE(centralStart >>> 0, 16)
    eocd.writeUInt16LE(0, 20)
    await writeChunk(res, eocd)
    offset += eocd.length
  }

  return { addBuffer, addFile, finish }
}

export function sanitizeArchiveFileName(raw, fallback = 'file') {
  let cleaned = ''
  for (const ch of String(raw ?? '').normalize('NFKC')) {
    const code = ch.codePointAt(0)
    cleaned += code < 32 || code === 127 || '\\/:*?"<>|'.includes(ch) ? '_' : ch
  }
  let name = cleaned.replace(/^\.+/, '').trim()
  if (!name) return fallback
  if (name.length > 120) {
    const dot = name.lastIndexOf('.')
    const ext = dot > 0 && name.length - dot <= 12 ? name.slice(dot) : ''
    name = `${name.slice(0, 120 - ext.length)}${ext}`
  }
  return name || fallback
}
