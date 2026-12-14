// Sharing a replay: publish the replay-codec bytes as an immutable link, copy
// that link, or save the file. The bytes are what the viewer already fetched, so
// sharing never re-records anything.

import { replayApiFetch } from '../backend';

export function replayShareUrl(id: string): string {
  return `${window.location.origin}/r/${encodeURIComponent(id)}`;
}

// Upload for sharing. Throws 'login' when the server needs an account (the link
// itself is public — only publishing one is account-gated).
export async function uploadReplayForShare(bytes: Uint8Array): Promise<string> {
  const res = await replayApiFetch('/api/replays', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: bytes.slice().buffer as ArrayBuffer,
  });
  if (!res.ok) throw new Error(res.status === 401 ? 'login' : 'failed');
  const json = (await res.json()) as { id?: unknown };
  if (typeof json.id !== 'string' || !json.id) throw new Error('failed');
  return json.id;
}

export function downloadReplayFile(bytes: Uint8Array, name: string): void {
  const blob = new Blob([bytes.slice().buffer as ArrayBuffer], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
