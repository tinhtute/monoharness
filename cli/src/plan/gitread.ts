// In-process git reader for `zhrn plan` (R10, Q22).
//
// The fast path reads the index, refs and objects straight from disk, and only on a
// positively verified layout: index chosen from GIT_INDEX_FILE (else <git-dir>/index),
// resolved git dir (linked worktrees through `commondir`), SHA-1, the files ref backend
// (loose refs plus packed-refs), index v2/v3 without a split or sparse index, loose and
// packed objects. Anything else, and any read error, goes through the git CLI. Every
// object the fast path returns is hash-checked against its id, so a wrong read becomes a
// fallback instead of wrong bytes.
//
// Semantics (git is the oracle): `null` means git says there is no such blob or revision;
// a failing git CLI throws. Paths are repository-root-relative, as in `git show :path`.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, fstatSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve as resolvePath } from 'node:path'
import { inflateSync } from 'node:zlib'

import type { GitReader } from './types'

export type { GitReader }

export interface GitReadTrace {
  op: 'readIndexFile' | 'readAt' | 'resolve' | 'mergeBase'
  via: 'fast' | 'cli'
  /** Why the fast path was not taken: `unsupported: …` (allowlist) or `read error: …`. */
  reason?: string
}

export interface GitReaderOptions {
  /** Environment the reader honours and hands to the git CLI; default `process.env`. */
  env?: Record<string, string | undefined>
  /** Called once per read with the path taken. */
  trace?: (event: GitReadTrace) => void
}

class Unsupported extends Error {}

interface Layout {
  gitDir: string
  commonDir: string
  objects: string
}

interface GitObject {
  type: string
  data: Buffer
}

const OID = /^[0-9a-f]{40}$/
const REF = /^refs\/[A-Za-z0-9._\/-]+$/
const PER_WORKTREE_REF = /^refs\/(bisect|worktree|rewritten)(\/|$)/
// Environment that moves the object store, the common dir or the ref namespace.
const ENV_DENY = ['GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_REPLACE_REF_BASE']
// Index extensions that do not change what an entry means.
const INDEX_EXT_OK = new Set(['TREE', 'REUC', 'UNTR', 'FSMN', 'EOIE', 'IEOT'])

function at(buf: Buffer, i: number): number {
  const v = buf[i]
  if (v === undefined) throw new Error('short read')
  return v
}

function errCode(e: unknown): string | undefined {
  return typeof e === 'object' && e !== null && 'code' in e ? String((e as { code: unknown }).code) : undefined
}

function readIfExists(path: string): Buffer | null {
  try {
    return readFileSync(path)
  } catch (e) {
    const code = errCode(e)
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') return null
    throw e
  }
}

function isCleanPath(path: string): boolean {
  if (path === '' || path.startsWith('/')) return false
  for (const part of path.split('/')) if (part === '' || part === '.' || part === '..') return false
  return true
}

// ---- layout ---------------------------------------------------------------------------

function checkConfig(text: string): void {
  let section = ''
  for (const raw of text.split('\n')) {
    let line = raw.trim()
    if (line === '' || line[0] === '#' || line[0] === ';') continue
    if (line.endsWith('\\')) throw new Unsupported('config continuation line')
    if (line[0] === '[') {
      const m = /^\[([A-Za-z0-9.-]+)(\s+"(?:[^"\\]|\\.)*")?\]\s*(.*)$/.exec(line)
      if (!m) throw new Unsupported('config section not understood')
      section = (m[1] ?? '').toLowerCase() + (m[2] === undefined ? '' : ' "sub"')
      line = m[3] ?? ''
      if (line === '' || line[0] === '#' || line[0] === ';') continue
    }
    const m = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=\s*(.*))?$/.exec(line)
    if (!m) throw new Unsupported('config line not understood')
    const key = (m[1] ?? '').toLowerCase()
    const value = (m[2] ?? '').trim().toLowerCase()
    if (section === 'core' && key === 'repositoryformatversion') {
      if (value !== '0' && value !== '1') throw new Unsupported('repository format version ' + value)
    } else if (section.startsWith('extensions')) {
      // worktreeConfig only adds config.worktree, which moves neither the index, the refs nor the objects.
      const ok = section === 'extensions' && ((key === 'objectformat' && value === 'sha1') || (key === 'refstorage' && value === 'files') || key === 'worktreeconfig')
      if (!ok) throw new Unsupported('extension ' + key + '=' + value)
    }
  }
}

function findLayout(cwd: string, env: Record<string, string | undefined>): Layout {
  for (const name of ENV_DENY) if (env[name]) throw new Unsupported(name + ' is set')
  let gitDir: string | undefined
  if (env.GIT_DIR) {
    gitDir = resolvePath(cwd, env.GIT_DIR)
  } else {
    for (let dir = resolvePath(cwd); ; dir = dirname(dir)) {
      const dotGit = join(dir, '.git')
      let st
      try {
        st = statSync(dotGit)
      } catch {
        st = undefined
      }
      if (st?.isDirectory()) {
        gitDir = dotGit
        break
      }
      if (st?.isFile()) {
        const m = /^gitdir: (.+)\n?$/.exec(readFileSync(dotGit, 'utf8'))
        if (!m?.[1]) throw new Unsupported('.git file not understood')
        gitDir = resolvePath(dir, m[1])
        break
      }
      if (dirname(dir) === dir) throw new Unsupported('no .git found')
    }
  }
  if (!statSync(gitDir).isDirectory()) throw new Unsupported('git dir is not a directory')
  const common = readIfExists(join(gitDir, 'commondir'))
  const commonDir = common === null ? gitDir : resolvePath(gitDir, common.toString('utf8').trim())
  if (readIfExists(join(gitDir, 'HEAD')) === null) throw new Unsupported('no HEAD in git dir')
  const config = readIfExists(join(commonDir, 'config'))
  if (config === null) throw new Unsupported('no config in git dir')
  checkConfig(config.toString('utf8'))
  const objects = join(commonDir, 'objects')
  if (!statSync(objects).isDirectory()) throw new Unsupported('no objects directory')
  const alternates = readIfExists(join(objects, 'info', 'alternates'))
  if (alternates !== null && alternates.toString('utf8').trim() !== '') throw new Unsupported('alternates')
  // git honours replace refs on every object read; this reader does not.
  let replace = false
  try {
    replace = statSync(join(commonDir, 'refs', 'replace')).isDirectory()
  } catch {
    replace = false
  }
  if (replace || readIfExists(join(commonDir, 'packed-refs'))?.includes(' refs/replace/')) throw new Unsupported('replace refs')
  return { gitDir, commonDir, objects }
}

// ---- index ----------------------------------------------------------------------------

function indexPath(cwd: string, env: Record<string, string | undefined>, layout: Layout): string {
  const fromEnv = env.GIT_INDEX_FILE
  if (!fromEnv) return join(layout.gitDir, 'index')
  if (isAbsolute(fromEnv)) return fromEnv
  // git reads a relative GIT_INDEX_FILE from the worktree root; only there is the base known.
  let atRoot = false
  try {
    statSync(join(cwd, '.git'))
    atRoot = true
  } catch {
    atRoot = false
  }
  if (!atRoot) throw new Unsupported('relative GIT_INDEX_FILE outside the worktree root')
  return resolvePath(cwd, fromEnv)
}

/** Stage-0 entry for `path`, or null when the (fully walked, well-formed) index has none. */
function indexLookup(buf: Buffer, path: Buffer): { oid: string; mode: number } | null {
  if (buf.length < 32 || buf.toString('latin1', 0, 4) !== 'DIRC') throw new Error('not an index file')
  const version = buf.readUInt32BE(4)
  if (version !== 2 && version !== 3) throw new Unsupported('index version ' + version)
  const count = buf.readUInt32BE(8)
  const end = buf.length - 20
  let pos = 12
  let found: { oid: string; mode: number } | null = null
  for (let i = 0; i < count; i++) {
    if (pos + 62 > end) throw new Error('index entry past the end')
    const flags = buf.readUInt16BE(pos + 60)
    let nameStart = pos + 62
    if (flags & 0x4000) {
      if (version < 3) throw new Error('extended flags in a v2 index')
      nameStart += 2
    }
    let nameLen = flags & 0xfff
    if (nameLen === 0xfff) {
      const nul = buf.indexOf(0, nameStart)
      if (nul < 0 || nul >= end) throw new Error('index entry name unterminated')
      nameLen = nul - nameStart
    }
    if (nameStart + nameLen >= end || at(buf, nameStart + nameLen) !== 0) throw new Error('index entry name unterminated')
    if (found === null && ((flags >> 12) & 3) === 0 && nameLen === path.length && buf.compare(path, 0, path.length, nameStart, nameStart + nameLen) === 0) {
      found = { oid: buf.toString('hex', pos + 40, pos + 60), mode: buf.readUInt32BE(pos + 24) }
    }
    pos += (nameStart - pos + nameLen + 8) & ~7
  }
  while (pos < end) {
    if (pos + 8 > end) throw new Error('index extension past the end')
    const sig = buf.toString('latin1', pos, pos + 4)
    if (sig === 'link') throw new Unsupported('split index (link extension)')
    if (sig === 'sdir') throw new Unsupported('sparse index (sdir extension)')
    if (!INDEX_EXT_OK.has(sig)) throw new Unsupported('index extension ' + JSON.stringify(sig))
    pos += 8 + buf.readUInt32BE(pos + 4)
  }
  if (pos !== end) throw new Error('index extensions do not end at the checksum')
  return found
}

// ---- objects --------------------------------------------------------------------------

function pread(fd: number, pos: number, len: number): Buffer {
  const buf = Buffer.allocUnsafe(len)
  let got = 0
  while (got < len) {
    const n = readSync(fd, buf, got, len - got, pos + got)
    if (n === 0) break
    got += n
  }
  return buf.subarray(0, got)
}

/** Offset of `oid` in the pack an idx (v2) describes, or null. */
function idxFind(idxFile: string, oid: Buffer): number | null {
  const fd = openSync(idxFile, 'r')
  try {
    const head = pread(fd, 0, 1032)
    if (head.length !== 1032 || head.readUInt32BE(0) !== 0xff744f63 || head.readUInt32BE(4) !== 2) throw new Error('pack idx is not v2')
    const first = at(oid, 0)
    const lo = first === 0 ? 0 : head.readUInt32BE(8 + (first - 1) * 4)
    const hi = head.readUInt32BE(8 + first * 4)
    const total = head.readUInt32BE(8 + 255 * 4)
    if (lo > hi || hi > total) throw new Error('pack idx fanout out of order')
    if (hi === lo) return null
    const names = pread(fd, 1032 + lo * 20, (hi - lo) * 20)
    if (names.length !== (hi - lo) * 20) throw new Error('pack idx truncated')
    let a = 0
    let b = hi - lo
    while (a < b) {
      const mid = (a + b) >>> 1
      const cmp = names.compare(oid, 0, 20, mid * 20, mid * 20 + 20)
      if (cmp === 0) {
        const word = pread(fd, 1032 + total * 24 + (lo + mid) * 4, 4)
        if (word.length !== 4) throw new Error('pack idx truncated')
        const value = word.readUInt32BE(0)
        if ((value & 0x80000000) === 0) return value
        const wide = pread(fd, 1032 + total * 28 + (value & 0x7fffffff) * 8, 8)
        if (wide.length !== 8) throw new Error('pack idx truncated')
        return Number(wide.readBigUInt64BE(0))
      }
      if (cmp < 0) a = mid + 1
      else b = mid
    }
    return null
  } finally {
    closeSync(fd)
  }
}

function applyDelta(base: Buffer, delta: Buffer): Buffer {
  let p = 0
  const varint = (): number => {
    let value = 0
    let shift = 1
    for (;;) {
      const c = at(delta, p++)
      value += (c & 0x7f) * shift
      shift *= 128
      if ((c & 0x80) === 0) return value
    }
  }
  if (varint() !== base.length) throw new Error('delta base size mismatch')
  const out = Buffer.allocUnsafe(varint())
  let o = 0
  while (p < delta.length) {
    const op = at(delta, p++)
    if (op & 0x80) {
      let off = 0
      let len = 0
      if (op & 0x01) off = at(delta, p++)
      if (op & 0x02) off += at(delta, p++) * 0x100
      if (op & 0x04) off += at(delta, p++) * 0x10000
      if (op & 0x08) off += at(delta, p++) * 0x1000000
      if (op & 0x10) len = at(delta, p++)
      if (op & 0x20) len += at(delta, p++) * 0x100
      if (op & 0x40) len += at(delta, p++) * 0x10000
      if (len === 0) len = 0x10000
      if (off + len > base.length || o + len > out.length) throw new Error('delta copy out of range')
      base.copy(out, o, off, off + len)
      o += len
    } else if (op > 0) {
      if (p + op > delta.length || o + op > out.length) throw new Error('delta insert out of range')
      delta.copy(out, o, p, p + op)
      p += op
      o += op
    } else {
      throw new Error('delta opcode 0')
    }
  }
  if (o !== out.length) throw new Error('delta result size mismatch')
  return out
}

const PACK_TYPES = ['', 'commit', 'tree', 'blob', 'tag']

function readPackAt(fd: number, packSize: number, offset: number, objects: string, depth: number): GitObject {
  if (depth > 256) throw new Error('delta chain too deep')
  const head = pread(fd, offset, 64)
  let p = 0
  let c = at(head, p++)
  const type = (c >> 4) & 7
  let size = c & 15
  let scale = 16
  while (c & 0x80) {
    c = at(head, p++)
    size += (c & 0x7f) * scale
    scale *= 128
  }
  let base: GitObject | undefined
  if (type === 6) {
    c = at(head, p++)
    let back = c & 0x7f
    while (c & 0x80) {
      c = at(head, p++)
      back = (back + 1) * 128 + (c & 0x7f)
    }
    if (back <= 0 || back > offset) throw new Error('delta base offset out of range')
    base = readPackAt(fd, packSize, offset - back, objects, depth + 1)
  } else if (type === 7) {
    if (head.length < p + 20) throw new Error('short read')
    base = readObject(objects, head.toString('hex', p, p + 20), depth + 1)
    p += 20
  } else if (type < 1 || type > 4) {
    throw new Error('pack object type ' + type)
  }
  const dataPos = offset + p
  const chunk = pread(fd, dataPos, Math.min(packSize - dataPos, size + (size >>> 6) + 256))
  const data = inflateSync(chunk)
  if (data.length !== size) throw new Error('pack object size mismatch')
  if (base === undefined) return { type: PACK_TYPES[type] ?? '', data }
  return { type: base.type, data: applyDelta(base.data, data) }
}

function readObjectRaw(objects: string, oid: string, depth: number): GitObject {
  const loose = readIfExists(join(objects, oid.slice(0, 2), oid.slice(2)))
  if (loose !== null) {
    const raw = inflateSync(loose)
    const nul = raw.indexOf(0)
    const m = nul < 0 ? null : /^(blob|tree|commit|tag) (\d+)$/.exec(raw.toString('latin1', 0, nul))
    if (!m) throw new Error('loose object header not understood')
    const data = raw.subarray(nul + 1)
    if (data.length !== Number(m[2])) throw new Error('loose object size mismatch')
    return { type: m[1] ?? '', data }
  }
  const packDir = join(objects, 'pack')
  let names: string[] = []
  try {
    names = readdirSync(packDir)
  } catch (e) {
    if (errCode(e) !== 'ENOENT') throw e
  }
  const oidBytes = Buffer.from(oid, 'hex')
  for (const name of names) {
    if (!name.endsWith('.idx')) continue
    const offset = idxFind(join(packDir, name), oidBytes)
    if (offset === null) continue
    const fd = openSync(join(packDir, name.slice(0, -4) + '.pack'), 'r')
    try {
      return readPackAt(fd, fstatSync(fd).size, offset, objects, depth)
    } finally {
      closeSync(fd)
    }
  }
  // Never "no such object": it may live somewhere this reader does not look.
  throw new Error('object ' + oid + ' not found')
}

/** Reads and hash-checks one object. */
function readObject(objects: string, oid: string, depth = 0): GitObject {
  const obj = readObjectRaw(objects, oid, depth)
  const hash = createHash('sha1').update(obj.type + ' ' + obj.data.length + '\0').update(obj.data).digest('hex')
  if (hash !== oid) throw new Error('object ' + oid + ' fails its hash check')
  return obj
}

// ---- refs and trees -------------------------------------------------------------------

function lookupRef(layout: Layout, name: string, depth = 0): string {
  if (depth > 5) throw new Error('symbolic ref chain too deep')
  if (name !== 'HEAD') {
    if (!REF.test(name) || name.includes('..') || name.includes('//') || name.endsWith('/') || name.endsWith('.lock')) throw new Unsupported('ref name not on the allowlist')
    if (PER_WORKTREE_REF.test(name)) throw new Unsupported('per-worktree ref')
  }
  const loose = readIfExists(name === 'HEAD' ? join(layout.gitDir, 'HEAD') : join(layout.commonDir, name))
  if (loose !== null) {
    const text = loose.toString('utf8').trim()
    if (OID.test(text)) return text
    if (text.startsWith('ref: ')) return lookupRef(layout, text.slice(5).trim(), depth + 1)
    throw new Error('ref file not understood')
  }
  const packed = readIfExists(join(layout.commonDir, 'packed-refs'))
  if (packed !== null) {
    for (const line of packed.toString('utf8').split('\n')) {
      if (line.length > 41 && line[40] === ' ' && line.slice(41) === name) {
        const oid = line.slice(0, 40)
        if (!OID.test(oid)) throw new Error('packed-refs line not understood')
        return oid
      }
    }
  }
  // Unborn branch or missing ref: let git give the answer.
  throw new Error('ref ' + name + ' not found')
}

function resolveRev(layout: Layout, rev: string): string {
  if (OID.test(rev)) {
    readObject(layout.objects, rev)
    return rev
  }
  if (rev === 'HEAD' || rev.startsWith('refs/')) return lookupRef(layout, rev)
  throw new Unsupported('revision syntax not on the allowlist')
}

function treeFind(tree: Buffer, name: Buffer): { mode: string; oid: string } | null {
  let p = 0
  while (p < tree.length) {
    const space = tree.indexOf(0x20, p)
    const nul = space < 0 ? -1 : tree.indexOf(0, space + 1)
    if (nul < 0 || nul + 21 > tree.length) throw new Error('tree entry not understood')
    if (nul - space - 1 === name.length && tree.compare(name, 0, name.length, space + 1, nul) === 0) {
      return { mode: tree.toString('latin1', p, space), oid: tree.toString('hex', nul + 1, nul + 21) }
    }
    p = nul + 21
  }
  return null
}

function readBlobAt(layout: Layout, rev: string, path: string): Buffer | null {
  let obj = readObject(layout.objects, resolveRev(layout, rev))
  for (let i = 0; obj.type !== 'tree'; i++) {
    const m = obj.type === 'tag' ? /^object ([0-9a-f]{40})\n/.exec(obj.data.toString('latin1', 0, 48)) : obj.type === 'commit' ? /^tree ([0-9a-f]{40})\n/.exec(obj.data.toString('latin1', 0, 46)) : null
    if (!m?.[1] || i > 16) throw new Error('revision does not peel to a tree')
    obj = readObject(layout.objects, m[1])
  }
  const parts = path.split('/')
  for (let i = 0; i < parts.length; i++) {
    const entry = treeFind(obj.data, Buffer.from(parts[i] ?? '', 'utf8'))
    if (entry === null) return null
    const last = i === parts.length - 1
    if (entry.mode === '160000') throw new Unsupported('gitlink')
    if (entry.mode === '40000') {
      if (last) return null
    } else if (!last) {
      return null
    }
    obj = readObject(layout.objects, entry.oid)
    if (obj.type !== (last ? 'blob' : 'tree')) throw new Error('tree entry type mismatch')
  }
  return obj.data
}

// ---- merge base ----------------------------------------------------------------------

interface CommitInfo {
  parents: string[]
  date: number
}

function readCommit(layout: Layout, oid: string): CommitInfo {
  const obj = readObject(layout.objects, oid)
  if (obj.type !== 'commit') throw new Unsupported('merge base of a ' + obj.type)
  const head = obj.data.toString('latin1', 0, Math.max(0, obj.data.indexOf('\n\n')))
  const parents: string[] = []
  let date: number | null = null
  for (const line of head.split('\n')) {
    if (line.startsWith('parent ')) {
      const p = line.slice(7)
      if (!OID.test(p)) throw new Error('commit parent not understood')
      parents.push(p)
    } else if (line.startsWith('committer ')) {
      const m = /> (\d+) [+-]\d{4}$/.exec(line)
      if (!m?.[1]) throw new Error('committer line not understood')
      date = Number(m[1])
    }
  }
  if (date === null) throw new Error('commit has no committer')
  return { parents, date }
}

const PARENT1 = 1
const PARENT2 = 2
const STALE = 4
const RESULT = 8

/**
 * git's paint_down_to_common, newest committer date first: the candidates every walk from
 * a and from b reaches before a common ancestor marks them stale. One candidate is the merge
 * base; more (criss-cross, or clock skew) is where git's own tie-break decides, so the CLI does.
 */
function mergeBaseOf(layout: Layout, a: string, b: string): string | null {
  for (const name of ['shallow', 'info/grafts']) if (readIfExists(join(layout.commonDir, name)) !== null) throw new Unsupported(name)
  const one = resolveRev(layout, a)
  const two = resolveRev(layout, b)
  if (one === two) {
    readCommit(layout, one)
    return one
  }
  const flags = new Map<string, number>()
  const commits = new Map<string, CommitInfo>()
  const info = (oid: string): CommitInfo => {
    let c = commits.get(oid)
    if (c === undefined) {
      c = readCommit(layout, oid)
      commits.set(oid, c)
    }
    return c
  }
  // Max-heap on committer date; equal dates pop in insertion order, as git's prio_queue does.
  const heap: { oid: string; date: number; n: number }[] = []
  let n = 0
  const before = (x: { date: number; n: number }, y: { date: number; n: number }): boolean => x.date > y.date || (x.date === y.date && x.n < y.n)
  const push = (oid: string): void => {
    const item = { oid, date: info(oid).date, n: n++ }
    heap.push(item)
    for (let i = heap.length - 1; i > 0; ) {
      const up = (i - 1) >> 1
      if (!before(heap[i]!, heap[up]!)) break
      ;[heap[i], heap[up]] = [heap[up]!, heap[i]!]
      i = up
    }
  }
  const pop = (): string => {
    const top = heap[0]!
    const last = heap.pop()!
    if (heap.length > 0) {
      heap[0] = last
      for (let i = 0; ; ) {
        const l = 2 * i + 1
        const r = l + 1
        let best = i
        if (l < heap.length && before(heap[l]!, heap[best]!)) best = l
        if (r < heap.length && before(heap[r]!, heap[best]!)) best = r
        if (best === i) break
        ;[heap[i], heap[best]] = [heap[best]!, heap[i]!]
        i = best
      }
    }
    return top.oid
  }
  flags.set(one, PARENT1)
  flags.set(two, PARENT2)
  push(one)
  push(two)
  const found: string[] = []
  while (heap.some((e) => ((flags.get(e.oid) ?? 0) & STALE) === 0)) {
    const oid = pop()
    let f = (flags.get(oid) ?? 0) & (PARENT1 | PARENT2 | STALE)
    if (f === (PARENT1 | PARENT2)) {
      if (((flags.get(oid) ?? 0) & RESULT) === 0) {
        flags.set(oid, (flags.get(oid) ?? 0) | RESULT)
        found.push(oid)
      }
      f |= STALE
    }
    for (const parent of info(oid).parents) {
      const pf = flags.get(parent) ?? 0
      if ((pf & f) === f) continue
      flags.set(parent, pf | f)
      push(parent)
    }
  }
  if (found.length > 1) throw new Unsupported('more than one merge base candidate')
  return found[0] ?? null
}

// ---- git CLI --------------------------------------------------------------------------

function gitCatFile(cwd: string, env: Record<string, string | undefined>, spec: string, content: boolean): { oid: string; type: string; data: Buffer } | null {
  if (spec.includes('\n')) throw new Error('git object name contains a newline')
  const r = spawnSync('git', ['cat-file', content ? '--batch' : '--batch-check'], { cwd, env: env as NodeJS.ProcessEnv, input: spec + '\n', maxBuffer: 0x7fffffff })
  if (r.error) throw r.error
  if (r.status !== 0) throw new Error('git cat-file failed (exit ' + r.status + '): ' + r.stderr.toString('utf8').trim())
  const out = r.stdout
  const nl = out.indexOf(10)
  const m = nl < 0 ? null : /^([0-9a-f]{40,64}) ([a-z]+) (\d+)$/.exec(out.toString('utf8', 0, nl))
  if (!m) return null // "<name> missing", "<name> ambiguous", …
  const size = Number(m[3])
  const data = content ? out.subarray(nl + 1, nl + 1 + size) : Buffer.alloc(0)
  if (content && data.length !== size) throw new Error('git cat-file output truncated')
  return { oid: m[1] ?? '', type: m[2] ?? '', data }
}

// ---- reader ---------------------------------------------------------------------------

export function createGitReader(cwd: string, options: GitReaderOptions = {}): GitReader {
  const env = options.env ?? process.env
  let layout: Layout | Error | undefined

  const getLayout = (): Layout => {
    if (layout === undefined) {
      try {
        layout = findLayout(cwd, env)
      } catch (e) {
        layout = e instanceof Error ? e : new Error(String(e))
      }
    }
    if (layout instanceof Error) throw layout
    return layout
  }

  const run = <T>(op: GitReadTrace['op'], fast: (layout: Layout) => T, cli: () => T): T => {
    let reason: string
    try {
      const value = fast(getLayout())
      options.trace?.({ op, via: 'fast' })
      return value
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e)
      reason = (e instanceof Unsupported ? 'unsupported: ' : 'read error: ') + message
    }
    const value = cli()
    options.trace?.({ op, via: 'cli', reason })
    return value
  }

  const cliBlob = (spec: string): Uint8Array | null => {
    const r = gitCatFile(cwd, env, spec, true)
    return r !== null && r.type === 'blob' ? r.data : null
  }

  return {
    async readIndexFile(path) {
      return run<Uint8Array | null>(
        'readIndexFile',
        (l) => {
          if (!isCleanPath(path)) throw new Unsupported('path is not a clean root-relative path')
          const entry = indexLookup(readFileSync(indexPath(cwd, env, l)), Buffer.from(path, 'utf8'))
          if (entry === null) return null
          if (entry.mode >>> 12 === 0o16) throw new Unsupported('gitlink')
          const obj = readObject(l.objects, entry.oid)
          if (obj.type !== 'blob') throw new Error('index entry is not a blob')
          return obj.data
        },
        () => cliBlob(':0:' + path),
      )
    },
    async readAt(rev, path) {
      return run<Uint8Array | null>(
        'readAt',
        (l) => {
          if (!isCleanPath(path)) throw new Unsupported('path is not a clean root-relative path')
          return readBlobAt(l, rev, path)
        },
        () => cliBlob(rev + ':' + path),
      )
    },
    async mergeBase(a, b) {
      return run<string | null>(
        'mergeBase',
        (l) => mergeBaseOf(l, a, b),
        () => {
          const r = spawnSync('git', ['merge-base', a, b], { cwd, env: env as NodeJS.ProcessEnv })
          if (r.error) throw r.error
          if (r.status === 1 && r.stdout.length === 0) return null
          if (r.status !== 0) throw new Error('git merge-base failed (exit ' + r.status + '): ' + r.stderr.toString('utf8').trim())
          return r.stdout.toString('utf8').trim()
        },
      )
    },
    async resolve(rev) {
      return run<string | null>(
        'resolve',
        (l) => resolveRev(l, rev),
        () => gitCatFile(cwd, env, rev, false)?.oid ?? null,
      )
    },
  }
}
