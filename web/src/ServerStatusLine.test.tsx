import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ServerStatusLine } from './ServerStatusLine.tsx';

function mockFetch(impl: () => Promise<Response>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(impl);
}

describe('ServerStatusLine', () => {
  it('reports a healthy server', async () => {
    const fetchSpy = mockFetch(() => Promise.resolve(Response.json({ status: 'ok' })));
    render(<ServerStatusLine />);
    expect(screen.getByRole('status')).toHaveTextContent('Checking server');
    expect(await screen.findByText('Server is running')).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/health',
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it('reports an unavailable database', async () => {
    mockFetch(() => Promise.resolve(Response.json({ status: 'unavailable' }, { status: 503 })));
    render(<ServerStatusLine />);
    expect(await screen.findByText(/database is unavailable/)).toBeInTheDocument();
  });

  it('reports an unreachable server', async () => {
    mockFetch(() => Promise.reject(new TypeError('network down')));
    render(<ServerStatusLine />);
    expect(await screen.findByText('Server is unreachable')).toBeInTheDocument();
  });

  it('treats an unexpected response body as unreachable', async () => {
    mockFetch(() => Promise.resolve(new Response('<html>proxy error</html>', { status: 502 })));
    render(<ServerStatusLine />);
    expect(await screen.findByText('Server is unreachable')).toBeInTheDocument();
  });
});
