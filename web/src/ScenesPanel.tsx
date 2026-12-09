import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { listScenes, type Scene } from './api.ts';

/**
 * The campaign's scenes on its page, each opening the preparation page.
 * Preparing needs no session; players see a scene only when it is shown.
 */
export function ScenesPanel({ campaignId }: { campaignId: string }) {
  const [scenes, setScenes] = useState<Scene[] | null | 'error'>(null);
  const scenesPath = `/campaigns/${encodeURIComponent(campaignId)}/scenes`;

  useEffect(() => {
    let cancelled = false;
    listScenes(campaignId).then(
      (s) => {
        if (!cancelled) setScenes(s);
      },
      () => {
        if (!cancelled) setScenes('error');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [campaignId]);

  return (
    <section aria-labelledby="scenes-heading" className="panel stack">
      <h2 id="scenes-heading">Scenes</h2>
      {scenes === null && <p aria-busy="true">Loading…</p>}
      {scenes === 'error' && (
        <p role="alert" className="error">
          Couldn’t load the scenes.
        </p>
      )}
      {Array.isArray(scenes) &&
        (scenes.length === 0 ? (
          <p className="hint">
            A scene is a battle map with its tokens. Prepare them here before the session.
          </p>
        ) : (
          <ul className="scene-list" aria-label="Scenes">
            {scenes.map((s) => (
              <li key={s.id}>
                <Link to={`${scenesPath}?scene=${encodeURIComponent(s.id)}`}>{s.name}</Link>
              </li>
            ))}
          </ul>
        ))}
      <Link className="button secondary" to={scenesPath}>
        {Array.isArray(scenes) && scenes.length === 0 ? 'Prepare a scene' : 'Prepare scenes'}
      </Link>
    </section>
  );
}
