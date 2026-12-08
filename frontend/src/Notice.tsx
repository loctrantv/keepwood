import { useEffect, useRef } from "react";

export const NOTICE_KEY = "keepwood.notice.v1";

export default function Notice({ onClose }: { onClose: () => void }) {
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    btn.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="notice-title" onClick={(e) => e.stopPropagation()}>
        <div className="eyebrow">About this demo</div>
        <h2 id="notice-title">Keepwood: pay for forests that stay standing</h2>
        <p>
          Keepwood tests a simple idea: a funder commits a payment for a forest parcel, free satellite data checks whether the forest
          is still there, and the payment is released to the forest steward only if it is. Otherwise the funder is refunded. Payments
          run on the Fiber Network, and the hash of every piece of evidence is recorded on the CKB blockchain so anyone can check it.
        </p>
        <div className="disclaimer">
          <div className="strong">Please note</div>
          <ul>
            <li>
              All results are <b>for reference only</b>. They are produced automatically from public satellite imagery (Sentinel-2,
              Sentinel-1, Landsat) with simple demo thresholds, and <b>have not yet been validated against ground-truth (field)
              data at the surveyed sites</b>.
            </li>
            <li>
              Carbon figures (tCO2e) are rough estimates from IPCC default factors. They are not measured, not carbon credits, and
              must not be used for offset or carbon-neutral claims.
            </li>
            <li>Results must not be used as legal, financial or compliance evidence, nor as a claim about any landowner or community.</li>
            <li>The control parcels and the INPE DETER alert are used only as public reference examples.</li>
            <li>Everything runs on CKB <b>testnet</b>. No real money is involved.</li>
          </ul>
        </div>
        <p className="muted small">Built for the CKBoost "Show Me the Use Case: Fiber Network" hackathon.</p>
        <button ref={btn} className="primary" onClick={onClose}>I understand</button>
      </div>
    </div>
  );
}
