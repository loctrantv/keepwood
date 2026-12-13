import { Alert, Button, Modal } from "./ui";

export const NOTICE_KEY = "keepwood.notice.v1";

export default function Notice({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} eyebrow="About this demo" title="Keepwood: pay for forests that stay standing"
      footer={<Button variant="primary" onClick={onClose} data-autofocus>I understand</Button>}>
      <p>
        A funder commits a payment for a forest parcel, public satellite imagery checks whether the forest is still standing, and the
        payment is released to the forest steward only if it is. Otherwise the funder is refunded automatically. Payments run on Fiber
        Network, and a SHA-256 fingerprint of every verification report is anchored on CKB so anyone can verify it independently.
      </p>
      <Alert tone="warning" title="Demo limitations">
        <ul className="disclaimer">
          <li>All results are <b>for reference only</b>. They come automatically from public satellite imagery (Sentinel-2 optical,
            Sentinel-1 radar, Landsat) with prototype thresholds and <b>have not been validated against field data</b>.</li>
          <li>Carbon figures (tCO2e) are rough IPCC default estimates. They are not measured on site, not carbon credits, and must not
            be used for offset or carbon-neutral claims.</li>
          <li>Results are not legal, financial or compliance evidence, nor a claim about any landowner or community.</li>
          <li>Reference sites and the INPE DETER deforestation alert are public examples only.</li>
          <li>Everything runs on CKB <b>testnet</b>. No real money is involved.</li>
        </ul>
      </Alert>
      <p className="note">Built for the CKBoost "Show Me the Use Case: Fiber Network" hackathon.</p>
    </Modal>
  );
}
