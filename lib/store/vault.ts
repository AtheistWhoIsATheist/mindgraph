import fs from 'node:fs';
import path from 'node:path';
import { sha256Hex } from '../pipeline/verify';

const CORPUS_ROOT = path.resolve(process.cwd(), 'data', 'vault');
const VAULT_NOTES_ROOT = path.resolve(process.cwd(), 'data', 'vault-notes');

export interface VaultWriteResult {
  sha256: string;
  relativePath: string;
  absolutePath: string;
  bytes: number;
  alreadyExisted: boolean;
}

export function ensureVaultDir(): void {
  fs.mkdirSync(CORPUS_ROOT, { recursive: true });
}

export function ensureVaultNotesDir(): void {
  fs.mkdirSync(VAULT_NOTES_ROOT, { recursive: true });
}

/**
 * Writes immutable bytes into the hash-addressed vault (Class 1 Canonical Store).
 * Never overwrites an existing hash file.
 */
export function writeImmutableVaultFile(
  content: Buffer,
  extension = '.txt',
): VaultWriteResult {
  ensureVaultDir();
  const sha256 = sha256Hex(content);
  const shard = sha256.slice(0, 2);
  const safeExt = extension.startsWith('.') ? extension.toLowerCase() : `.${extension.toLowerCase()}`;
  const cleanExt = /^\.[a-z0-9]{1,8}$/.test(safeExt) ? safeExt : '.txt';
  const shardDir = path.join(CORPUS_ROOT, shard);
  fs.mkdirSync(shardDir, { recursive: true });

  const fileName = `${sha256}${cleanExt}`;
  const absolutePath = path.resolve(shardDir, fileName);
  if (!absolutePath.startsWith(CORPUS_ROOT + path.sep)) {
    throw new Error('Resolved vault path escaped corpus root.');
  }
  const relativePath = `vault/${shard}/${fileName}`;

  if (fs.existsSync(absolutePath)) {
    const stat = fs.statSync(absolutePath);
    return {
      sha256,
      relativePath,
      absolutePath,
      bytes: stat.size,
      alreadyExisted: true,
    };
  }

  fs.writeFileSync(absolutePath, content, { flag: 'wx' });
  try {
    fs.chmodSync(absolutePath, 0o444);
  } catch {
    // Some container/virtual filesystems disallow chmod; wx immutability remains active
  }
  return {
    sha256,
    relativePath,
    absolutePath,
    bytes: content.length,
    alreadyExisted: false,
  };
}

export function resolveVaultAbsolutePath(relativePath: string): string {
  const cleaned = relativePath.replace(/^vault\//, '');
  const resolved = path.resolve(CORPUS_ROOT, cleaned);
  if (!resolved.startsWith(CORPUS_ROOT + path.sep)) {
    throw new Error(`Path traversal rejected for vault path: ${relativePath}`);
  }
  return resolved;
}

export function readVaultText(relativePath: string): string {
  const abs = resolveVaultAbsolutePath(relativePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Immutable source missing from vault: ${relativePath}`);
  }
  return fs.readFileSync(abs, 'utf8');
}

/**
 * Vault Sovereignty Write-Back Executor (§5.4 & EC-22 / EC-23):
 * Called ONLY after explicit human curator approval of a pending writeback_proposals row.
 * Confined strictly inside data/vault-notes/ with explicit traversal rejection and trailing path.sep check;
 * never mutates immutable SHA-256 files in data/vault/.
 */
export function writeApprovedVaultNote(
  targetFilename: string,
  markdownAppend: string,
): { relativePath: string; bytesWritten: number } {
  ensureVaultNotesDir();
  const raw = targetFilename.trim();
  if (
    !raw ||
    raw.includes('..') ||
    raw.includes('/') ||
    raw.includes('\\') ||
    raw.includes('\0') ||
    path.isAbsolute(raw)
  ) {
    throw new Error(`Path traversal rejected for vault note: ${targetFilename}`);
  }

  const sanitized = raw.replace(/[^a-zA-Z0-9._-]/g, '-');
  const safeName = sanitized.endsWith('.md') ? sanitized : `${sanitized}.md`;
  const resolved = path.resolve(VAULT_NOTES_ROOT, safeName);
  if (!resolved.startsWith(VAULT_NOTES_ROOT + path.sep)) {
    throw new Error(`Path traversal rejected for vault note: ${targetFilename}`);
  }

  const block = `\n\n${markdownAppend.trim()}\n`;
  if (fs.existsSync(resolved)) {
    fs.appendFileSync(resolved, block, 'utf8');
  } else {
    fs.writeFileSync(resolved, `# Curator Vault Note — ${safeName}\n${block}`, 'utf8');
  }
  const stat = fs.statSync(resolved);
  return {
    relativePath: `vault-notes/${safeName}`,
    bytesWritten: stat.size,
  };
}
