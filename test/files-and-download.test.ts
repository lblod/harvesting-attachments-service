import http from 'http';
import type { AddressInfo } from 'net';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { linkOrCopy, pathToShareUri, shareUriToPath } from '../lib/files';
import {
  assertPublicUrl,
  download,
  DownloadError,
  fileNameFromUrl,
  isPrivateAddress,
} from '../lib/download';

let dir: string;
let server: http.Server;
let base: string;

// A local server standing in for the public consultation environments
// (raadpleegomgevingen) of local governments.
beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'attachments-test-'));
  server = http.createServer((req, res) => {
    const url = req.url ?? '';
    if (url.startsWith('/bijlage.pdf')) {
      res.writeHead(200, { 'content-type': 'application/pdf' });
      res.end('%PDF-1.7 fake pdf');
    } else if (url === '/octet') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end('%PDF-1.4 served as octet-stream');
    } else if (url === '/not-available') {
      // What a publication server returns, with status 200, for a link it
      // does not know.
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(
        '<!DOCTYPE html><html><body>De gevraagde publicatie is niet beschikbaar.</body></html>',
      );
    } else if (url === '/html-as-octet') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      res.end('\n  <html><body>Login</body></html>');
    } else if (url === '/large') {
      res.writeHead(200, { 'content-type': 'application/pdf' });
      res.end(Buffer.alloc(2048, 'a'));
    } else if (url === '/redirect') {
      res.writeHead(302, {
        location: '/bijlage.pdf?filename=Reglement%20luiers.pdf',
      });
      res.end();
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.close();
  await fs.rm(dir, { recursive: true, force: true });
});

const options = { maxBytes: 1024, timeoutMs: 5000, allowPrivateHosts: true };

describe('share:// URIs', () => {
  test('map onto the share folder and back', () => {
    expect(shareUriToPath('share://attachments/x.pdf', '/share')).toBe(
      '/share/attachments/x.pdf',
    );
    expect(pathToShareUri('/share/attachments/x.pdf', '/share')).toBe(
      'share://attachments/x.pdf',
    );
  });

  test('refuse a path outside the share folder', () => {
    expect(() => shareUriToPath('share://../etc/passwd', '/share')).toThrow();
    expect(() => pathToShareUri('/etc/passwd', '/share')).toThrow();
  });
});

describe('linkOrCopy', () => {
  test('makes a hard link that survives removing the original name', async () => {
    const source = path.join(dir, 'source.txt');
    const target = path.join(dir, 'tasks', 'link.txt');
    await fs.writeFile(source, 'content');

    await linkOrCopy(source, target);
    await fs.rm(target);

    expect(await fs.readFile(source, 'utf8')).toBe('content');
  });
});

describe('download', () => {
  test('downloads a PDF with its type, size and extension', async () => {
    const result = await download(
      `${base}/bijlage.pdf`,
      path.join(dir, 'a'),
      options,
    );

    expect(result).toMatchObject({
      format: 'application/pdf',
      extension: 'pdf',
      size: '%PDF-1.7 fake pdf'.length,
      fileName: 'bijlage.pdf',
    });
    expect(await fs.readFile(path.join(dir, 'a.pdf'), 'utf8')).toBe(
      '%PDF-1.7 fake pdf',
    );
  });

  test('recognises a PDF served as octet-stream by its content', async () => {
    const result = await download(
      `${base}/octet`,
      path.join(dir, 'b'),
      options,
    );

    expect(result.format).toBe('application/pdf');
    expect(result.extension).toBe('pdf');
  });

  test('follows redirects, and the filename parameter names the file', async () => {
    const result = await download(
      `${base}/redirect`,
      path.join(dir, 'c'),
      options,
    );

    expect(result.fileName).toBe('Reglement luiers.pdf');
  });

  test('refuses a file larger than the maximum and leaves nothing behind', async () => {
    await expect(
      download(`${base}/large`, path.join(dir, 'd'), options),
    ).rejects.toBeInstanceOf(DownloadError);

    const left = (await fs.readdir(dir)).filter((file) =>
      file.startsWith('d.'),
    );
    expect(left).toEqual([]);
  });

  test('turns an HTTP error into a download error', async () => {
    await expect(
      download(`${base}/missing.pdf`, path.join(dir, 'e'), options),
    ).rejects.toThrow(/HTTP 404/);
  });

  test('refuses a web page and leaves no file behind', async () => {
    for (const url of [`${base}/not-available`, `${base}/html-as-octet`]) {
      const target = path.join(dir, 'web-page', path.basename(url));

      const failure = download(url, target, options);

      await expect(failure).rejects.toBeInstanceOf(DownloadError);
      await expect(failure).rejects.toThrow(/web page/);
      expect(await fs.readdir(path.dirname(target))).toEqual([]);
    }
  });

  test('refuses a URL in the private network', async () => {
    await expect(
      download(`${base}/bijlage.pdf`, path.join(dir, 'f'), {
        ...options,
        allowPrivateHosts: false,
      }),
    ).rejects.toThrow(/private address/);
  });
});

describe('assertPublicUrl', () => {
  test('refuses URLs inside the stack or the private network', async () => {
    await expect(
      assertPublicUrl('http://virtuoso:8890/sparql'),
    ).rejects.toThrow(/not a public host name/);
    await expect(assertPublicUrl('http://10.0.0.5/x.pdf')).rejects.toThrow(
      /private address/,
    );
    await expect(assertPublicUrl('file:///etc/passwd')).rejects.toThrow(
      /only http\(s\)/,
    );
  });

  // URL writes these hosts in hex: [::ffff:7f00:1], [::ffff:a9fe:a9fe] and
  // [::ffff:a00:1].
  test('refuses IPv4-mapped IPv6 addresses of the private network', async () => {
    for (const url of [
      'http://[::ffff:127.0.0.1]/x.pdf',
      'http://[::ffff:169.254.169.254]/x.pdf',
      'http://[::ffff:10.0.0.1]/x.pdf',
    ]) {
      await expect(assertPublicUrl(url)).rejects.toThrow(/private address/);
    }
  });
});

describe('isPrivateAddress', () => {
  test('tells private addresses from public ones', () => {
    expect(isPrivateAddress('192.168.1.10')).toBe(true);
    expect(isPrivateAddress('::1')).toBe(true);
    expect(isPrivateAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateAddress('::ffff:7f00:1')).toBe(true);
    expect(isPrivateAddress('fe90::1')).toBe(true);
    expect(isPrivateAddress('fd12::1')).toBe(true);
    expect(isPrivateAddress('8.8.8.8')).toBe(false);
    expect(isPrivateAddress('::ffff:808:808')).toBe(false);
    expect(isPrivateAddress('2001:4860:4860::8888')).toBe(false);
  });
});

describe('fileNameFromUrl', () => {
  test('reads the filename parameter or the last path segment', () => {
    expect(
      fileNameFromUrl(
        'https://lblod.zele.be/GetPublication/?filename=Besluitenlijst.pdf',
      ),
    ).toBe('Besluitenlijst.pdf');
    expect(fileNameFromUrl('https://vlavirgem.be/bijlages/84112ac5.pdf')).toBe(
      '84112ac5.pdf',
    );
  });
});
