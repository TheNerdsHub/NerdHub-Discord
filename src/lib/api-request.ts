export function createApiFetch(baseUrl: string, token?: string) {
  const root = baseUrl.replace(/\/+$/, '');
  return (path: string, options?: RequestInit): Promise<Response> => {
    const headers = new Headers(options?.headers);
    if (token) headers.set('Authorization', `Bearer ${token}`);
    return fetch(`${root}${path}`, { ...options, signal: options?.signal ?? AbortSignal.timeout(8000), headers });
  };
}
