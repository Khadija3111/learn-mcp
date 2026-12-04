// Cloudflare Workers types
interface KVNamespace {
  get(key: string, type?: "text" | "json" | "arrayBuffer" | "stream"): Promise<string | object | ArrayBuffer | ReadableStream | null>;
  put(key: string, value: string | ArrayBuffer | ReadableStream, options?: { expiration?: number; expirationTtl?: number; metadata?: unknown }): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; limit?: number; cursor?: string }): Promise<{ keys: Array<{ name: string; expiration?: number; metadata?: unknown }>; list_complete: boolean; cursor?: string }>;
}

interface RequestInit {
  method?: string;
  headers?: HeadersInit;
  body?: BodyInit | null;
  redirect?: RequestRedirect;
  signal?: AbortSignal;
  cf?: RequestInitCfProperties;
}

interface RequestInitCfProperties {
  cacheTtl?: number;
  cacheEverything?: boolean;
  cacheKey?: string;
  resolveOverride?: string;
  scrapeShield?: boolean;
  apps?: boolean;
  image?: { fit?: "scale-down" | "contain" | "cover" | "crop"; width?: number; height?: number; quality?: number; format?: "auto" | "avif" | "webp" | "jpeg" | "png"; anim?: boolean; metadata?: "none" | "copyright" | "all" };
}

interface IncomingMessageCfProperties<RequestData = unknown> {
  requestPriority?: string;
  clientTcpRtt?: number;
  clientRequestHTTPProtocol?: string;
  requestTimestamp?: number[];
  edgeRequestKeepAliveStatus?: number;
  edgeRequestSentRetry?: boolean;
  edgeRequestClientAddressHeader?: string;
  edgeRequestClientAcceptEncodingHeader?: string;
  edgeRequestClientAcceptLanguageHeader?: string;
  edgeRequestClientUserAgentHeader?: string;
  edgeRequestClientDeviceTypeHeader?: string;
  edgeRequestClientCountryHeader?: string;
  edgeRequestClientASNHeader?: string;
  edgeRequestClientIPHeader?: string;
  edgeRequestClientIPClassHeader?: string;
  edgeRequestClientIPLatitudeHeader?: string;
  edgeRequestClientIPLongitudeHeader?: string;
  edgeRequestClientIPTimezoneHeader?: string;
  edgeRequestClientIPAccuracyRadiusHeader?: string;
  edgeRequestClientIPPostalCodeHeader?: string;
  edgeRequestClientIPMetroCodeHeader?: string;
  edgeRequestClientIPISPHeader?: string;
  edgeRequestClientIPConnectionTypeHeader?: string;
  [key: string]: unknown;
}

// Re-export standard types
declare global {
  interface URL {
    href: string;
    origin: string;
    protocol: string;
    username: string;
    password: string;
    host: string;
    hostname: string;
    port: string;
    pathname: string;
    search: string;
    searchParams: URLSearchParams;
    hash: string;
    toString(): string;
    toJSON(): string;
  }

  var URL: {
    prototype: URL;
    new(url: string, base?: string | URL): URL;
    createObjectURL(object: Blob | MediaSource): string;
    revokeObjectURL(url: string): void;
    canParse(url: string, base?: string): boolean;
    parse(url: string, base?: string): URL | null;
  };

  interface Request {
    method: string;
    url: string;
    headers: Headers;
    body: ReadableStream | null;
    bodyUsed: boolean;
    signal: AbortSignal;
    cf: IncomingMessageCfProperties;
    clone(): Request;
    arrayBuffer(): Promise<ArrayBuffer>;
    blob(): Promise<Blob>;
    formData(): Promise<FormData>;
    json(): Promise<unknown>;
    text(): Promise<string>;
  }

  var Request: {
    prototype: Request;
    new(input: RequestInfo | URL, init?: RequestInit): Request;
  };

  interface Response {
    type: ResponseType;
    url: string;
    redirected: boolean;
    status: number;
    ok: boolean;
    statusText: string;
    headers: Headers;
    body: ReadableStream | null;
    bodyUsed: boolean;
    clone(): Response;
    arrayBuffer(): Promise<ArrayBuffer>;
    blob(): Promise<Blob>;
    formData(): Promise<FormData>;
    json(): Promise<unknown>;
    text(): Promise<string>;
  }

  var Response: {
    prototype: Response;
    new(body?: BodyInit | null, init?: ResponseInit): Response;
    error(): Response;
    redirect(url: string | URL, status?: number): Response;
    json(data: unknown, init?: ResponseInit): Response;
  };
}

interface Env {
  NOTES: KVNamespace;
}