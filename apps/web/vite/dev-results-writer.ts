import type { Plugin } from 'vite';

// RED stub (plan 02-03 Task 2): the contract only. GREEN replaces every body.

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
export type DevApiServer = {
  middlewares: {
    use(
      path: string,
      handle: (request: DevApiRequest, response: DevApiResponse, next: DevApiNext) => unknown,
    ): unknown;
  };
};
export type DevApiOptions = { root: string; repoRoot: string };

export function createDevApiHandler(_options: DevApiOptions): DevApiHandler {
  return async (_request, response) => {
    response.end('');
  };
}

export function devResultsWriter(_options: DevApiOptions) {
  return {
    name: '',
    apply: 'build' as 'serve' | 'build',
    configureServer(_server: DevApiServer) {},
  } satisfies Plugin;
}
