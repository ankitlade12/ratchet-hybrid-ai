import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Plugin } from 'vite';

// Dev-server-only results writer (D-40). Dev pages served by vite dev (the D-21 probe, the overnight
// record page) persist results and recordings same-origin through /dev-api:
//   POST /dev-api/append?run=R&file=F  JSON lines appended to <root>/R/F.jsonl
//   GET  /dev-api/read?run=R&file=F    those lines (empty when nothing was appended)
//   POST /dev-api/put?run=R&file=F     one JSON document written to <root>/R/F.json
//   GET  /dev-api/fixture?name=N       a fixed allowlist of repo files
// A build never runs this plugin (apply: 'serve'), so none of it ships.

export type DevApiRequest = {
  method?: string | undefined;
  url?: string | undefined;
  headers: { readonly [name: string]: string | string[] | undefined };
  [Symbol.asyncIterator](): AsyncIterator<Uint8Array | string>;
};
export type DevApiResponse = {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  end(body?: string): unknown;
};
export type DevApiNext = (error?: unknown) => void;
export type DevApiHandler = (
  request: DevApiRequest,
  response: DevApiResponse,
  next: DevApiNext,
) => Promise<void>;
// The part of Vite's dev server the plugin touches, so tests drive it with plain objects.
export type DevApiServer = {
  middlewares: {
    use(
      path: string,
      handle: (request: DevApiRequest, response: DevApiResponse, next: DevApiNext) => unknown,
    ): unknown;
  };
};
// root: where runs live (the repo's .recordings); repoRoot: where fixtures are read from.
export type DevApiOptions = { root: string; repoRoot: string };

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_BODY_BYTES = 8 * 1024 * 1024;
const FIXTURES: Readonly<Record<string, string>> = {
  'spike-tickets': 'packages/router/test/fixtures/spike-001/tickets.json',
  'spike-followup': 'packages/router/test/fixtures/spike-001/followup-latest.json',
  'prompts-lock': 'packages/router/prompts.lock.json',
};
const ROUTES: Readonly<Record<string, string>> = {
  '/append': 'POST',
  '/read': 'GET',
  '/put': 'POST',
  '/fixture': 'GET',
};

let sequence = 0;

class Refusal extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function createDevApiHandler({ root, repoRoot }: DevApiOptions): DevApiHandler {
  const base = path.resolve(root);
  // Appends to one file run one at a time, so lines from concurrent posts never interleave.
  const queues = new Map<string, Promise<unknown>>();

  function target(params: URLSearchParams, extension: '.jsonl' | '.json'): string {
    const run = params.get('run') ?? '';
    const file = params.get('file') ?? '';
    if (!NAME.test(run) || !NAME.test(file)) {
      throw new Refusal(400, 'run and file must match ^[a-z0-9][a-z0-9-]{0,39}$');
    }
    const resolved = path.resolve(base, run, `${file}${extension}`);
    if (!resolved.startsWith(base + path.sep)) throw new Refusal(400, 'path outside the root');
    return resolved;
  }

  function serially(file: string, write: () => Promise<void>): Promise<void> {
    const done = (queues.get(file) ?? Promise.resolve()).then(write, write);
    // The next write waits for this one whether it succeeds or fails.
    const settled = done.catch(() => undefined);
    queues.set(file, settled);
    return done;
  }

  async function append(params: URLSearchParams, request: DevApiRequest): Promise<string> {
    const file = target(params, '.jsonl');
    const lines = (await readBody(request)).split('\n').filter((line) => line.trim() !== '');
    if (lines.length === 0) throw new Refusal(400, 'no JSON lines');
    const records = lines.map((line) => JSON.stringify(parseJson(line)));
    await serially(file, async () => {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.appendFile(file, `${records.join('\n')}\n`);
    });
    return JSON.stringify({ appended: records.length });
  }

  async function read(params: URLSearchParams): Promise<string> {
    const format = params.get('format') ?? 'jsonl';
    if (format !== 'json' && format !== 'jsonl') throw new Refusal(400, 'unsupported read format');
    const file = target(params, format === 'json' ? '.json' : '.jsonl');
    try {
      return await fs.readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw error;
    }
  }

  // Written to a temporary name and renamed, so a reader never sees half a document.
  async function put(params: URLSearchParams, request: DevApiRequest): Promise<string> {
    const file = target(params, '.json');
    const document = parseJson(await readBody(request));
    sequence += 1;
    const temporary = `${file}.${process.pid}.${sequence}.tmp`;
    await serially(file, async () => {
      await fs.mkdir(path.dirname(file), { recursive: true });
      try {
        await fs.writeFile(temporary, `${JSON.stringify(document, null, 2)}\n`);
        await fs.rename(temporary, file);
      } finally {
        await fs.rm(temporary, { force: true });
      }
    });
    return JSON.stringify({ written: true });
  }

  async function fixture(params: URLSearchParams): Promise<string> {
    const relative = own(FIXTURES, params.get('name') ?? '');
    if (relative === undefined) throw new Refusal(404, 'unknown fixture');
    const file = path.join(repoRoot, relative);
    try {
      return await fs.readFile(file, 'utf8');
    } catch {
      throw new Refusal(404, 'fixture file missing');
    }
  }

  return async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost');
    response.setHeader('cache-control', 'no-store');
    try {
      const method = own(ROUTES, url.pathname);
      if (method === undefined) throw new Refusal(404, 'not found');
      // A page on another site can POST text here with no preflight; only the dev page's own
      // fetch is marked same-origin by the browser, and a script or plain-http origin sends none.
      if (request.headers['sec-fetch-site'] !== 'same-origin') {
        throw new Refusal(403, 'same-origin requests only');
      }
      if (request.method !== method) throw new Refusal(405, `use ${method}`);
      const params = url.searchParams;
      if (url.pathname === '/append') return send(response, 200, await append(params, request));
      if (url.pathname === '/put') return send(response, 200, await put(params, request));
      if (url.pathname === '/read') {
        return send(
          response,
          200,
          await read(params),
          params.get('format') === 'json'
            ? 'application/json; charset=utf-8'
            : 'application/x-ndjson; charset=utf-8',
        );
      }
      return send(response, 200, await fixture(params));
    } catch (error) {
      if (error instanceof Refusal) {
        return send(response, error.status, JSON.stringify({ error: error.message }));
      }
      return send(response, 500, JSON.stringify({ error: 'internal error' }));
    }
  };
}

function send(
  response: DevApiResponse,
  status: number,
  body: string,
  type = 'application/json; charset=utf-8',
): void {
  response.statusCode = status;
  response.setHeader('content-type', type);
  response.end(body);
}

// Own keys only, so a name such as constructor never reaches Object.prototype.
function own(record: Readonly<Record<string, string>>, key: string): string | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Refusal(400, 'the body is not JSON');
  }
}

async function readBody(request: DevApiRequest): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request) {
    const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk;
    size += bytes.length;
    // Past the cap the rest is drained and dropped, so the 413 still reaches the page.
    if (size <= MAX_BODY_BYTES) chunks.push(bytes);
  }
  if (size > MAX_BODY_BYTES) throw new Refusal(413, 'the body is over 8 MB');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new Refusal(400, 'the body is not UTF-8');
  }
}

export function devResultsWriter(options: DevApiOptions) {
  return {
    name: 'ratchet:dev-results-writer',
    apply: 'serve',
    configureServer(server: DevApiServer) {
      server.middlewares.use('/dev-api', createDevApiHandler(options));
    },
  } satisfies Plugin;
}
