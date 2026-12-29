/**
 * Ad hoc code signature for a macOS executable, written on any platform:
 * `bun scripts/sign-mac.ts FILE IDENTIFIER`.
 *
 * macOS kills an Apple silicon executable whose signature doesn't cover it,
 * and Bun appends the bundle after its own was made. `codesign --sign -` fixes
 * that on a Mac, but its padding changes with the macOS version, so two Macs
 * give two files for one commit. An ad hoc signature holds no key, only
 * hashes of the file's pages, so this writes it the same everywhere. A real
 * Mac still judges the result, with `codesign --verify --strict`.
 *
 * The format is xnu's osfmt/kern/cs_blobs.h. Mach-O is little-endian, the
 * signature big-endian.
 */
import { chmodSync, renameSync } from "node:fs";
import { warn } from "../src/log";

const MH_MAGIC_64 = 0xfeedfacf;
const CPU_ARM64 = 0x0100000c;
const LC_SEGMENT_64 = 0x19;
const LC_CODE_SIGNATURE = 0x1d;
const MH_EXECUTE = 2;

const SUPERBLOB = 0xfade0cc0;
const CODE_DIRECTORY = 0xfade0c02;
const REQUIREMENTS = 0xfade0c01;
const CMS_WRAPPER = 0xfade0b01;
const VERSION_WITH_EXEC_SEGMENT = 0x20400;
const FLAG_ADHOC = 0x2;
const EXEC_SEGMENT_MAIN_BINARY = 1;
const HASH = 32;
/** Two hashes ahead of the pages': of Info.plist, which there is none of, and of the requirements. */
const SPECIAL_SLOTS = 2;
const HEADER = 88;

const align = (n: number, to: number) => Math.ceil(n / to) * to;
const sha256 = (b: Uint8Array) => new Bun.CryptoHasher("sha256").update(b).digest();

type Segment = { at: number; fileOffset: number; fileSize: number };

/** The load commands a signature reads and changes. */
function layout(file: DataView) {
  if (file.byteLength < 32 || file.getUint32(0, true) !== MH_MAGIC_64) {
    throw new Error("not a 64-bit Mach-O file for one architecture");
  }
  if (file.getUint32(12, true) !== MH_EXECUTE) throw new Error("not an executable");
  const segments = new Map<string, Segment>();
  let signature: number | undefined;
  let at = 32;
  for (let i = 0; i < file.getUint32(16, true); i++) {
    const command = file.getUint32(at, true);
    if (command === LC_CODE_SIGNATURE) signature = at;
    if (command === LC_SEGMENT_64) {
      const name = new TextDecoder().decode(
        new Uint8Array(file.buffer, file.byteOffset + at + 8, 16),
      );
      segments.set(name.replace(/\0+$/, ""), {
        at,
        fileOffset: Number(file.getBigUint64(at + 40, true)),
        fileSize: Number(file.getBigUint64(at + 48, true)),
      });
    }
    at += file.getUint32(at + 4, true);
  }
  const text = segments.get("__TEXT");
  const linkedit = segments.get("__LINKEDIT");
  if (!text || !linkedit) throw new Error("no __TEXT or no __LINKEDIT segment");
  // Bun's own executable is signed, so the command and its place are there.
  if (signature === undefined) throw new Error("no signature to replace");
  return { text, linkedit, signature, arm64: file.getUint32(4, true) === CPU_ARM64 };
}

export function signAdHoc(input: Uint8Array, identifier: string): Uint8Array {
  const { text, linkedit, signature, arm64 } = layout(
    new DataView(input.buffer, input.byteOffset, input.byteLength),
  );
  const start = new DataView(input.buffer, input.byteOffset).getUint32(signature + 8, true);
  if (start % 16 !== 0 || start > input.byteLength) throw new Error("a signature out of place");
  const pageBits = arm64 ? 14 : 12;
  const page = 1 << pageBits;
  const pages = Math.ceil(start / page);

  const id = new TextEncoder().encode(`${identifier}\0`);
  const hashes = HEADER + id.length + SPECIAL_SLOTS * HASH;
  const directorySize = hashes + pages * HASH;
  const requirements = new Uint8Array(12);
  const cms = new Uint8Array(8);
  const index = 12 + 3 * 8;
  const total = index + directorySize + requirements.length + cms.length;
  const reserved = align(total, 16);

  // The load commands are part of what is signed, so they change first.
  const out = new Uint8Array(start + reserved);
  out.set(input.subarray(0, start));
  const file = new DataView(out.buffer);
  file.setUint32(signature + 12, reserved, true);
  const size = start + reserved - linkedit.fileOffset;
  file.setBigUint64(linkedit.at + 48, BigInt(size), true);
  file.setBigUint64(linkedit.at + 32, BigInt(align(size, 1 << 14)), true);

  const words = (at: number, ...values: number[]) => {
    for (const [i, value] of values.entries()) file.setUint32(at + i * 4, value);
  };
  const directory = start + index;
  const requirementsAt = directory + directorySize;
  const cmsAt = requirementsAt + requirements.length;
  words(start, SUPERBLOB, total, 3);
  words(start + 12, 0, index, 2, index + directorySize, 0x10000, cmsAt - start);
  words(requirementsAt, REQUIREMENTS, requirements.length, 0);
  words(cmsAt, CMS_WRAPPER, cms.length);

  words(directory, CODE_DIRECTORY, directorySize, VERSION_WITH_EXEC_SEGMENT, FLAG_ADHOC);
  words(directory + 16, hashes, HEADER, SPECIAL_SLOTS, pages, start);
  out.set([HASH, 2 /* SHA-256 */, 0, pageBits], directory + 36);
  file.setBigUint64(directory + 64, BigInt(text.fileOffset));
  file.setBigUint64(directory + 72, BigInt(text.fileSize));
  file.setBigUint64(directory + 80, BigInt(EXEC_SEGMENT_MAIN_BINARY));
  out.set(id, directory + HEADER);
  // Special slots count backwards from the first page's: requirements are the second.
  out.set(
    sha256(out.subarray(requirementsAt, requirementsAt + requirements.length)),
    directory + hashes - 2 * HASH,
  );
  for (let i = 0; i < pages; i++) {
    const end = Math.min((i + 1) * page, start);
    out.set(sha256(out.subarray(i * page, end)), directory + hashes + i * HASH);
  }
  return out;
}

if (import.meta.main) {
  const [path, identifier] = process.argv.slice(2);
  if (!path || !identifier) {
    warn("Usage: bun scripts/sign-mac.ts FILE IDENTIFIER");
    process.exit(1);
  }
  const signed = signAdHoc(new Uint8Array(await Bun.file(path).arrayBuffer()), identifier);
  // A new file and not the old one written over: macOS remembers a file it
  // has run, and kills it when its pages change under it.
  await Bun.write(`${path}.signed`, signed);
  chmodSync(`${path}.signed`, 0o755);
  renameSync(`${path}.signed`, path);
}
