import fs from 'fs';
import fsp from 'fs/promises';
import path from 'path';
import { createHash } from 'crypto';
import { Readable } from 'stream';
import type { ReadableStream } from 'stream/web';
import net from 'net';
import dns from 'dns/promises';

// The extension of a downloaded file, by its media type.
const EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':
    'docx',
  'application/vnd.oasis.opendocument.text': 'odt',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'text/html': 'html',
  'text/plain': 'txt',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

// The media types of web pages: what a server returns instead of a document,
// such as an error or login page.
const WEB_PAGE_TYPES = new Set(['text/html', 'application/xhtml+xml']);

const MAX_REDIRECTS = 5;

export class DownloadError extends Error {}

export type DownloadOptions = {
  // The largest file that is downloaded, in bytes.
  maxBytes: number;
  timeoutMs: number;
  // Only for development: allow hosts in the private network.
  allowPrivateHosts?: boolean;
};

export type DownloadResult = {
  path: string;
  format: string;
  extension: string;
  size: number;
  sha256: string;
  fileName?: string;
};

// Whether an IP address is loopback, private, link-local or otherwise not
// public.
export function isPrivateAddress(address: string): boolean {
  if (net.isIPv4(address)) {
    const [a, b] = address.split('.').map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  const lower = address.toLowerCase();
  if (lower.startsWith('::ffff:')) {
    return isPrivateAddress(lower.slice(7));
  }
  return (
    lower === '::' ||
    lower === '::1' ||
    lower.startsWith('fc') ||
    lower.startsWith('fd') ||
    lower.startsWith('fe80')
  );
}

/* Refuses URLs that point inside the stack or the private network, such as
   http://virtuoso:8890: the URLs come from the public consultation
   environments (raadpleegomgevingen) of local governments, which this service
   does not control. Hosts without a dot (docker service names) and hosts
   resolving to a private address are refused.
   param:
   - url: the URL to check
   - options.allowPrivateHosts: only for development, skip the host checks
   throws:
   - a DownloadError when the URL is refused
*/
export async function assertPublicUrl(
  url: string,
  { allowPrivateHosts = false }: { allowPrivateHosts?: boolean } = {},
): Promise<void> {
  const { protocol, hostname } = new URL(url);
  if (protocol !== 'http:' && protocol !== 'https:') {
    throw new DownloadError(
      `Refusing ${url}: only http(s) URLs are downloaded`,
    );
  }
  if (allowPrivateHosts) {
    return;
  }
  const host = hostname.replace(/^\[|\]$/g, '');
  if (!net.isIP(host) && !host.includes('.')) {
    throw new DownloadError(`Refusing ${url}: not a public host name`);
  }
  let addresses: { address: string }[];
  try {
    addresses = net.isIP(host)
      ? [{ address: host }]
      : await dns.lookup(host, { all: true });
  } catch (e) {
    const { code, message } = e as NodeJS.ErrnoException;
    throw new DownloadError(
      `Downloading ${url} failed: cannot resolve ${host} (${code || message})`,
    );
  }
  if (addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new DownloadError(
      `Refusing ${url}: ${host} resolves to a private address`,
    );
  }
}

/* A fetch that checks every hop of a redirect chain with assertPublicUrl.
   param:
   - url: the URL to fetch
   - options.signal: aborts the fetch
   - options.allowPrivateHosts: only for development, skip the host checks
   returns:
   - the response and the URL it came from, after the redirects
*/
async function fetchPublic(
  url: string,
  {
    signal,
    allowPrivateHosts,
  }: { signal: AbortSignal; allowPrivateHosts: boolean },
): Promise<{ response: Response; finalUrl: string }> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicUrl(current, { allowPrivateHosts });
    const response = await fetch(current, { redirect: 'manual', signal });
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      current = new URL(location, current).toString();
      continue;
    }
    return { response, finalUrl: current };
  }
  throw new DownloadError(
    `Downloading ${url} failed: more than ${MAX_REDIRECTS} redirects`,
  );
}

// The media type of a content type, e.g. "application/pdf" of
// "application/pdf; charset=binary".
export function mediaType(contentType: string | null | undefined): string {
  return (
    (contentType || '').split(';')[0].trim().toLowerCase() ||
    'application/octet-stream'
  );
}

// Whether a file is a web page (HTML), whatever its declared media type: by
// its first bytes.
export async function isHtmlFile(filePath: string): Promise<boolean> {
  const handle = await fsp.open(filePath, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(
      Buffer.alloc(512),
      0,
      512,
      0,
    );
    const start = buffer
      .subarray(0, bytesRead)
      .toString('utf8')
      .replace(/^\uFEFF/, '')
      .trimStart()
      .toLowerCase();
    return start.startsWith('<!doctype html') || start.startsWith('<html');
  } finally {
    await handle.close();
  }
}

// Whether a file starts like a PDF ("%PDF-"), whatever the server said its
// type is.
export async function isPdfFile(filePath: string): Promise<boolean> {
  const handle = await fsp.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(5);
    const { bytesRead } = await handle.read(buffer, 0, 5, 0);
    return bytesRead === 5 && buffer.toString('latin1') === '%PDF-';
  } finally {
    await handle.close();
  }
}

// The file name of a URL: its filename query parameter (vendors such as
// LBLODWeb use ?filename=) or its last path segment.
export function fileNameFromUrl(url: string): string | undefined {
  try {
    const parsed = new URL(url);
    const fromQuery = parsed.searchParams.get('filename');
    if (fromQuery) {
      return path.basename(fromQuery);
    }
    const segment = decodeURIComponent(
      parsed.pathname.split('/').filter(Boolean).pop() || '',
    );
    return segment || undefined;
  } catch {
    return undefined;
  }
}

// The message of a failed download, for an error that is no DownloadError.
function failureMessage(url: string, e: unknown): string {
  const { name, message } = e as Error;
  return `Downloading ${url} failed: ${name === 'TimeoutError' ? 'timeout' : message}`;
}

/* Downloads a URL to a file, at most maxBytes and within timeoutMs. The file
   is first written next to the target and only renamed into place when
   complete. A web page is refused: an attachment is a document, and a web
   page is what a server returns instead, such as "publication not
   available".
   param:
   - url: the URL to download
   - targetWithoutExtension: the path of the file, without its extension; the
     extension follows from the media type
   - options: see DownloadOptions
   returns:
   - the path, media type, extension, size and hash of the file, and its file
     name according to the URL
   throws:
   - a DownloadError when the download fails or is refused; no file is left
     behind
*/
export async function download(
  url: string,
  targetWithoutExtension: string,
  { maxBytes, timeoutMs, allowPrivateHosts = false }: DownloadOptions,
): Promise<DownloadResult> {
  let response: Response;
  let finalUrl: string;
  try {
    ({ response, finalUrl } = await fetchPublic(url, {
      signal: AbortSignal.timeout(timeoutMs),
      allowPrivateHosts,
    }));
  } catch (e) {
    if (e instanceof DownloadError) {
      throw e;
    }
    throw new DownloadError(failureMessage(url, e));
  }
  if (!response.ok) {
    throw new DownloadError(
      `Downloading ${url} failed: HTTP ${response.status}`,
    );
  }
  const declared = Number(response.headers.get('content-length'));
  if (declared && declared > maxBytes) {
    await response.body?.cancel();
    throw new DownloadError(
      `Downloading ${url} failed: ${declared} bytes is more than the maximum of ${maxBytes}`,
    );
  }

  const temp = `${targetWithoutExtension}.download`;
  await fsp.mkdir(path.dirname(temp), { recursive: true });
  const hash = createHash('sha256');
  let size = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      const out = fs.createWriteStream(temp);
      const body = Readable.fromWeb(response.body as ReadableStream);
      body.on('data', (chunk: Buffer) => {
        size += chunk.length;
        hash.update(chunk);
        if (size > maxBytes) {
          body.destroy(
            new DownloadError(
              `Downloading ${url} failed: more than the maximum of ${maxBytes} bytes`,
            ),
          );
        }
      });
      body.on('error', reject);
      out.on('error', reject);
      out.on('finish', resolve);
      body.pipe(out);
    });
  } catch (e) {
    await fsp.rm(temp, { force: true });
    if (e instanceof DownloadError) {
      throw e;
    }
    throw new DownloadError(failureMessage(url, e));
  }

  let format = mediaType(response.headers.get('content-type'));
  if (await isPdfFile(temp)) {
    format = 'application/pdf';
  } else if (WEB_PAGE_TYPES.has(format) || (await isHtmlFile(temp))) {
    await fsp.rm(temp, { force: true });
    throw new DownloadError(
      `Downloading ${url} failed: the server returned a web page (${format}), not a document`,
    );
  }
  const fileName = fileNameFromUrl(finalUrl || url);
  const extension =
    EXTENSIONS[format] ||
    path
      .extname(fileName || '')
      .slice(1)
      .toLowerCase() ||
    'bin';
  const target = `${targetWithoutExtension}.${extension}`;
  await fsp.rename(temp, target);
  return {
    path: target,
    format,
    extension,
    size,
    sha256: hash.digest('hex'),
    fileName,
  };
}
