import { useEffect, useState } from "react";
import { useNewVersion } from "../useNewVersion";

// Tells the user a newer version was deployed. Never reloads by itself, so a running job or player is not cut off.
export default function UpdateBanner() {
  const stale = useNewVersion();
  const [dismissed, setDismissed] = useState(false);
  useEffect(() => { if (!stale) setDismissed(false); }, [stale]);
  if (!stale || dismissed) return null;
  return (
    <div className="update" role="status">
      <span className="dot" />
      <span className="grow"><b>A new version is available.</b> <span className="update-more">Refresh to get the latest updates.</span></span>
      <button className="btn primary" onClick={() => window.location.reload()}>Refresh</button>
      <button className="update-x" aria-label="Dismiss" onClick={() => setDismissed(true)}>×</button>
    </div>
  );
}
