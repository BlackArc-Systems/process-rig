import React, { useEffect, useState } from "react";
import { ArrowDownToLine } from "lucide-react";

/** The Mac app's update line. In a browser there is no desktop bridge, so nothing shows. */
export default function UpdateNotice() {
  const desktop = window.processrigDesktop;
  const [notice, setNotice] = useState(null);
  useEffect(() => {
    if (!desktop) return undefined;
    const stop = desktop.onUpdateNotice(setNotice);
    desktop.updateNotice().then((current) => { if (current) setNotice(current); });
    return stop;
  }, []);
  if (!notice) return null;
  return <button type="button" className="rail-update" onClick={() => desktop.applyUpdate()}>
    <ArrowDownToLine size={15} aria-hidden="true"/>
    <span><strong>{notice.ready ? "Update ready" : "Update available"}</strong><small>{notice.version} · {notice.ready ? "Quit to install" : "Download"}</small></span>
  </button>;
}
