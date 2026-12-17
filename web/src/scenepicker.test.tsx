import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NewSceneDialog } from './BattleMap.tsx';

function map(id: string, name: string, folderId: string | null) {
  return {
    id,
    kind: 'map',
    name,
    mime: 'image/png',
    width: 300,
    height: 200,
    bytes: 1000,
    folderId,
    createdAt: '2026-12-08T00:00:00Z',
    updatedAt: '2026-12-08T00:00:00Z',
    uses: [],
  };
}

describe('new scene map picker', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('narrows the maps to a folder', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(
        Response.json({
          assets: [map('a1', 'Crypt', 'f1'), map('a2', 'Harbour', 'f2'), map('a3', 'Loose', null)],
          folders: [
            { id: 'f1', name: 'Crypts', count: 1 },
            { id: 'f2', name: 'Docks', count: 1 },
          ],
          usage: { bytes: 3000, quotaBytes: 1 << 30, count: 3, maxCount: 2000 },
          maxUploadBytes: 20 << 20,
          maxDimension: 8192,
        }),
      ),
    );
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <NewSceneDialog
          campaignId="c1"
          returnFocusTo={createRef()}
          onClose={() => undefined}
          onCreated={() => undefined}
        />
      </MemoryRouter>,
    );
    const dialog = await screen.findByRole('dialog', { name: 'New scene' });
    const names = () =>
      within(dialog)
        .getAllByRole('button', { pressed: false })
        .map((b) => b.textContent)
        .filter((t) => ['Crypt', 'Harbour', 'Loose'].includes(t));
    expect(
      await within(dialog).findAllByRole('button', { name: /Crypt|Harbour|Loose/ }),
    ).toHaveLength(3);

    await user.selectOptions(within(dialog).getByLabelText('Folder'), 'f1');
    expect(names()).toEqual(['Crypt']);
    await user.selectOptions(within(dialog).getByLabelText('Folder'), 'none');
    expect(names()).toEqual(['Loose']);
    await user.selectOptions(within(dialog).getByLabelText('Folder'), 'all');
    expect(names()).toHaveLength(3);
  });
});
