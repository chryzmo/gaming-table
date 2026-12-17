import { useRef, useState, type SubmitEvent } from 'react';
import {
  ApiError,
  createFolder,
  deleteFolder,
  maxFolderNameChars,
  renameFolder,
  type Folder,
} from './api.ts';
import { ConfirmDialog } from './ConfirmDialog.tsx';

/** How many folders a DM can keep; the server enforces it. */
export const maxFolders = 100;

function folderError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'folder_name_taken') return 'You already have a folder with that name.';
    if (err.code === 'invalid_name') {
      return `Enter a name of 1–${String(maxFolderNameChars)} characters.`;
    }
    if (err.code === 'limit_reached') return `You can have at most ${String(maxFolders)} folders.`;
  }
  return 'Could not save. Try again.';
}

function imagesLabel(n: number): string {
  return n === 1 ? '1 image' : `${String(n)} images`;
}

/** Creates, renames and deletes the DM's folders. Deleting keeps the images. */
export function FolderManager({
  folders,
  onChanged,
}: {
  folders: Folder[];
  onChanged: () => void;
}) {
  const [name, setName] = useState('');
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setAdding(true);
    setError(null);
    try {
      await createFolder(name);
      setName('');
      onChanged();
    } catch (err) {
      setError(folderError(err));
    } finally {
      setAdding(false);
    }
  }

  return (
    <div className="stack-tight">
      <form className="library-tools" onSubmit={(e) => void add(e)} noValidate>
        <label className="inline-select">
          New folder
          <input
            maxLength={maxFolderNameChars}
            value={name}
            placeholder="Name"
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </label>
        <button type="submit" className="secondary" disabled={adding || name.trim() === ''}>
          {adding ? 'Adding…' : 'Add folder'}
        </button>
      </form>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {folders.length === 0 ? (
        <p className="hint">No folders yet.</p>
      ) : (
        <ul className="folder-list" aria-label="Folders">
          {folders.map((f) => (
            <FolderRow key={f.id} folder={f} onChanged={onChanged} />
          ))}
        </ul>
      )}
    </div>
  );
}

function FolderRow({ folder, onChanged }: { folder: Folder; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(folder.name);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const deleteRef = useRef<HTMLButtonElement>(null);

  async function save(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await renameFolder(folder.id, name);
      setEditing(false);
      onChanged();
    } catch (err) {
      setError(folderError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <li aria-label={folder.name}>
      {editing ? (
        <form className="library-tools" onSubmit={(e) => void save(e)} noValidate>
          <label className="inline-select">
            Folder name
            <input
              autoFocus
              maxLength={maxFolderNameChars}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </label>
          <button type="submit" disabled={saving || name.trim() === ''}>
            {saving ? 'Saving…' : 'Save'}
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => {
              setEditing(false);
              setName(folder.name);
              setError(null);
            }}
          >
            Cancel
          </button>
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
        </form>
      ) : (
        <>
          <span className="player-name">{folder.name}</span>
          <span className="hint">{imagesLabel(folder.count)}</span>
          <button
            type="button"
            className="ghost"
            aria-label={`Rename ${folder.name}`}
            onClick={() => {
              setEditing(true);
            }}
          >
            Rename
          </button>
          <button
            ref={deleteRef}
            type="button"
            className="ghost danger-text"
            aria-label={`Delete ${folder.name}`}
            onClick={() => {
              setConfirmingDelete(true);
            }}
          >
            Delete
          </button>
        </>
      )}
      {confirmingDelete && (
        <ConfirmDialog
          title={`Delete the folder “${folder.name}”?`}
          confirmLabel="Delete folder"
          busyLabel="Deleting…"
          errorMessage="Could not delete. Try again."
          danger
          returnFocusTo={deleteRef}
          onClose={() => {
            setConfirmingDelete(false);
          }}
          onConfirm={async () => {
            try {
              await deleteFolder(folder.id);
            } catch (err) {
              if (!(err instanceof ApiError && err.status === 404)) throw err;
            }
            setConfirmingDelete(false);
            onChanged();
          }}
        >
          <p>
            {folder.count === 0
              ? 'The folder is empty.'
              : `Its ${imagesLabel(folder.count)} will not be deleted; they move to “No folder”.`}
          </p>
        </ConfirmDialog>
      )}
    </li>
  );
}
