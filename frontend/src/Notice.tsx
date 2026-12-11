import { Alert, Button, Modal } from "./ui";

export const NOTICE_KEY = "keepwood.notice.v1";

export default function Notice({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} eyebrow="About this demo" title="Keepwood: pay for forests that stay standing"
      footer={<Button variant="primary" onClick={onClose} data-autofocus>I understand</Button>}>
      <p>
        A funder commits a payment for a forest parcel, free satellite data checks whether the forest is still there, and the payment
        is released to the forest steward only if it is. Otherwise the funder is refunded. Payments run on the Fiber Network, and the
        hash of every piece of evidence is recorded on the CKB blockchain so anyone can check it.
      </p>
      <Alert tone="warning" title="Please note">
        <ul className="disclaimer">
          <li>All results are <b>for reference only</b>. They come automatically from public satellite imagery (Sentinel-2, Sentinel-1,
            Landsat) with demo thresholds and <b>have not been validated against field data at the surveyed sites</b>.</li>
          <li>Carbon figures (tCO2e) are rough IPCC default estimates. They are not measured, not carbon credits, and must not be used
            for offset or carbon-neutral claims.</li>
          <li>Results are not legal, financial or compliance evidence, nor a claim about any landowner or community.</li>
          <li>Control parcels and the INPE DETER alert are public reference examples only.</li>
          <li>Everything runs on CKB <b>testnet</b>. No real money is involved.</li>
        </ul>
      </Alert>
      <p className="note">Built for the CKBoost "Show Me the Use Case: Fiber Network" hackathon.</p>
    </Modal>
  );
}
