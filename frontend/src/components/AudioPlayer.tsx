import { useEffect, useState } from "react";
import { downloadAudio, fetchAudioUrl } from "../api";

export default function AudioPlayer({ path, filename }: { path: string; filename: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    let revoked = false, created: string | null = null;
    fetchAudioUrl(path).then((u) => { if (revoked) URL.revokeObjectURL(u); else { created = u; setUrl(u); } })
      .catch((e) => setError(e.message));
    return () => { revoked = true; if (created) URL.revokeObjectURL(created); };
  }, [path]);

  if (error) return <span className="error">{error}</span>;
  if (!url) return <span className="muted">Loading audio…</span>;
  return (
    <span className="player">
      <audio controls src={url} />
      <button onClick={() => downloadAudio(path, filename).catch((e) => setError(e.message))}>Download</button>
    </span>
  );
}
