/**
 * Headless environment shim for the Three.js GLTFExporter under Node.js.
 * Implements FileReader with onloadend support and binds self to globalThis.
 */

interface BlobLike {
  arrayBuffer?: () => Promise<ArrayBuffer>;
  text?: () => Promise<string>;
  type?: string;
}

type Callback = (event: { target: HeadlessFileReader }) => void;
type ErrorCallback = (err: unknown) => void;

let shimInstalled = false;

class HeadlessFileReader {
  result: ArrayBuffer | string | null = null;
  onload: Callback | null = null;
  onloadend: Callback | null = null;
  onerror: ErrorCallback | null = null;

  private fire(): void {
    if (typeof this.onload === 'function') {
      try {
        this.onload({ target: this });
      } catch {
        /* a caller's callback error must not abort the read */
      }
    }
    if (typeof this.onloadend === 'function') {
      try {
        this.onloadend({ target: this });
      } catch {
        /* same: the read already succeeded */
      }
    }
  }

  private handleError(err: unknown): void {
    if (typeof this.onerror === 'function') this.onerror(err);
  }

  readAsArrayBuffer(blob: BlobLike | null | undefined): void {
    if (!blob || typeof blob.arrayBuffer !== 'function') {
      this.handleError(new Error('Invalid blob passed to readAsArrayBuffer'));
      return;
    }
    blob
      .arrayBuffer()
      .then((buf) => {
        this.result = buf;
        this.fire();
      })
      .catch((err) => this.handleError(err));
  }

  readAsDataURL(blob: BlobLike | null | undefined): void {
    if (!blob || typeof blob.arrayBuffer !== 'function') {
      this.handleError(new Error('Invalid blob passed to readAsDataURL'));
      return;
    }
    blob
      .arrayBuffer()
      .then((buf) => {
        const mime = blob.type || 'application/octet-stream';
        this.result = `data:${mime};base64,${Buffer.from(buf).toString('base64')}`;
        this.fire();
      })
      .catch((err) => this.handleError(err));
  }

  readAsText(blob: BlobLike | null | undefined): void {
    if (!blob || typeof blob.text !== 'function') {
      this.handleError(new Error('Invalid blob passed to readAsText'));
      return;
    }
    blob
      .text()
      .then((txt) => {
        this.result = txt;
        this.fire();
      })
      .catch((err) => this.handleError(err));
  }
}

export function ensureHeadlessShim(): void {
  if (shimInstalled) return;

  const scope = globalThis as Record<string, unknown>;
  if (typeof scope.self === 'undefined') {
    scope.self = globalThis;
  }
  if (typeof scope.requestAnimationFrame === 'undefined') {
    scope.requestAnimationFrame = (cb: (t: number) => void) =>
      setTimeout(() => cb(Date.now()), 0);
  }
  if (typeof scope.FileReader === 'undefined') {
    scope.FileReader = HeadlessFileReader;
  }

  shimInstalled = true;
}
